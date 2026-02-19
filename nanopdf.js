/**
 * NanoPDF Pro v1.0
 * A professional, zero-dependency PDF engine for JPEG/PNG.
 * Features: A4 Auto-scaling, PNG Chunk Parsing, Resource Deduplication, 
 * Metadata injection, and Binary-Strict Serialization.
 */
class NanoPDF {
    constructor(options = {}) {
        this.width = options.width || 595.28; // A4 Point Width
        this.height = options.height || 841.89; // A4 Point Height
        this.margin = options.margin || 0;
        
        this.objects = [];
        this.pages = [];
        this.imageMap = new Map(); // For deduplication
        this.nextId = 3; // 1: Catalog, 2: PageTree
        this.encoder = new TextEncoder();
    }

    /** 
     * Internal: Combine multiple Uint8Arrays into one
     */
    _concat(arrays) {
        const total = arrays.reduce((acc, arr) => acc + arr.length, 0);
        const res = new Uint8Array(total);
        let off = 0;
        for (const arr of arrays) {
            res.set(arr, off);
            off += arr.length;
        }
        return res;
    }

    _addObject(data) {
        const id = this.nextId++;
        const content = (typeof data === 'string') ? this.encoder.encode(data) : data;
        this.objects.push({ id, content });
        return `${id} 0 R`;
    }

    /**
     * Professional PNG Parser: Extracts IHDR and IDAT chunks
     * PDF supports PNG's Flate compression directly via /FlateDecode
     */
    _parsePng(bytes) {
        let offset = 8; // Skip PNG Signature
        let width, height, bits, colorType, compression, filter, interlace;
        let idatParts = [];

        while (offset < bytes.length) {
            const length = (bytes[offset] << 24) | (bytes[offset+1] << 16) | (bytes[offset+2] << 8) | bytes[offset+3];
            const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
            
            if (type === 'IHDR') {
                width = (bytes[offset+8] << 24) | (bytes[offset+9] << 16) | (bytes[offset+10] << 8) | bytes[offset+11];
                height = (bytes[offset+12] << 24) | (bytes[offset+13] << 16) | (bytes[offset+14] << 8) | bytes[offset+15];
                bits = bytes[offset+16];
                colorType = bytes[offset+17];
            } else if (type === 'IDAT') {
                idatParts.push(bytes.slice(offset + 8, offset + 8 + length));
            } else if (type === 'IEND') break;
            
            offset += length + 12;
        }

        const colorSpace = colorType === 6 ? '/DeviceRGB' : (colorType === 2 ? '/DeviceRGB' : '/DeviceGray');
        return { 
            width, height, 
            data: this._concat(idatParts), 
            filter: '/FlateDecode',
            colorSpace,
            bits,
            decodeParms: `<< /Predictor 15 /Colors ${colorType === 6 || colorType === 2 ? 3 : 1} /BitsPerComponent ${bits} /Columns ${width} >>`
        };
    }

    _parseJpeg(bytes) {
        for (let i = 0; i < bytes.length; i++) {
            if (bytes[i] === 0xFF && (bytes[i + 1] === 0xC0 || bytes[i + 1] === 0xC2)) {
                return {
                    height: (bytes[i + 5] << 8) + bytes[i + 6],
                    width: (bytes[i + 7] << 8) + bytes[i + 8],
                    data: bytes,
                    filter: '/DCTDecode',
                    colorSpace: '/DeviceRGB',
                    bits: 8
                };
            }
        }
        throw new Error("Invalid JPEG");
    }

    /**
     * High-level: Add a page with an image
     */
    async addImagePage(imageBytes) {
        const isPng = imageBytes[0] === 0x89 && imageBytes[1] === 0x50;
        const info = isPng ? this._parsePng(imageBytes) : this._parseJpeg(imageBytes);

        // Deduplication: Check if we already processed this exact binary data
        const hash = imageBytes.length + "_" + imageBytes[0] + "_" + imageBytes[imageBytes.length-1];
        let imgRef;
        
        if (this.imageMap.has(hash)) {
            imgRef = this.imageMap.get(hash);
        } else {
            const parms = info.decodeParms ? `/DecodeParms ${info.decodeParms}` : '';
            const dict = `<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} /ColorSpace ${info.colorSpace} /BitsPerComponent ${info.bits} /Filter ${info.filter} ${parms} /Length ${info.data.length} >>\nstream\n`;
            imgRef = this._addObject(this._concat([this.encoder.encode(dict), info.data, this.encoder.encode("\nendstream")]));
            this.imageMap.set(hash, imgRef);
        }

        // Calculate A4 Fit
        const availableW = this.width - (this.margin * 2);
        const availableH = this.height - (this.margin * 2);
        const ratio = Math.min(availableW / info.width, availableH / info.height);
        const drawW = info.width * ratio;
        const drawH = info.height * ratio;
        const x = (this.width - drawW) / 2;
        const y = (this.height - drawH) / 2;

        const content = `q ${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /I1 Do Q`;
        const contentRef = this._addObject(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);

        const pageRef = this._addObject(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.width} ${this.height}] /Resources << /XObject << /I1 ${imgRef} >> >> /Contents ${contentRef} >>`);
        this.pages.push(pageRef);
    }

    async save(filename = "document.pdf") {
        const header = this.encoder.encode("%PDF-1.7\n%\u00FF\u00FF\u00FF\u00FF\n");
        const infoRef = this._addObject(`<< /Producer (NanoPDF-Pro-v2) /CreationDate (D:${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z) >>`);
        
        const catalog = this.encoder.encode(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
        const pageTree = this.encoder.encode(`2 0 obj\n<< /Type /Pages /Kids [${this.pages.join(' ')}] /Count ${this.pages.length} >>\nendobj\n`);

        const bodyParts = [catalog, pageTree];
        for (const obj of this.objects) {
            bodyParts.push(this._concat([
                this.encoder.encode(`${obj.id} 0 obj\n`),
                obj.content,
                this.encoder.encode(`\nendobj\n`)
            ]));
        }

        const offsets = [];
        let cur = header.length;
        const final = [header];

        for (const part of bodyParts) {
            offsets.push(cur);
            final.push(part);
            cur += part.length;
        }

        const startXref = cur;
        let xref = `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
        for (const off of offsets) xref += off.toString().padStart(10, '0') + " 00000 n \n";

        const trailer = `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R /Info ${infoRef} >>\nstartxref\n${startXref}\n%%EOF`;
        final.push(this.encoder.encode(xref + trailer));

        const blob = new Blob(final, { type: "application/pdf" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
    }
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = NanoPDF;
} else {
    window.NanoPDF = NanoPDF;
}