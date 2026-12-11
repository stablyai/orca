// Standard ITU-T T.81 Annex K quantization, Huffman, zigzag, and DCT basis tables for baseline JPEG encoding.

export const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
  13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
  45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63
])

export const STD_LUMA_QUANT = new Uint8Array([
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
  92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99
])

export const STD_CHROMA_QUANT = new Uint8Array([
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99
])

export const STD_DC_LUMA_BITS = new Uint8Array([0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0])
export const STD_DC_LUMA_VALS = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
export const STD_DC_CHROMA_BITS = new Uint8Array([0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0])
export const STD_DC_CHROMA_VALS = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])

export const STD_AC_LUMA_BITS = new Uint8Array([0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d])
export const STD_AC_LUMA_VALS = new Uint8Array([
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa
])

export const STD_AC_CHROMA_BITS = new Uint8Array([
  0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77
])
export const STD_AC_CHROMA_VALS = new Uint8Array([
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa
])

export type HuffmanLookup = { codes: Uint16Array; lengths: Uint8Array }

function buildHuffmanLookup(bits: Uint8Array, vals: Uint8Array): HuffmanLookup {
  const codes = new Uint16Array(256)
  const lengths = new Uint8Array(256)
  let code = 0
  let pos = 0
  for (let len = 1; len <= 16; len++) {
    const count = bits[len - 1]
    for (let i = 0; i < count; i++) {
      const sym = vals[pos++]
      codes[sym] = code++
      lengths[sym] = len
    }
    code <<= 1
  }
  return { codes, lengths }
}

export const HUFF_DC_LUMA = buildHuffmanLookup(STD_DC_LUMA_BITS, STD_DC_LUMA_VALS)
export const HUFF_AC_LUMA = buildHuffmanLookup(STD_AC_LUMA_BITS, STD_AC_LUMA_VALS)
export const HUFF_DC_CHROMA = buildHuffmanLookup(STD_DC_CHROMA_BITS, STD_DC_CHROMA_VALS)
export const HUFF_AC_CHROMA = buildHuffmanLookup(STD_AC_CHROMA_BITS, STD_AC_CHROMA_VALS)

// Precomputed 1D DCT-II basis: T[u * 8 + x] = 0.5 * C(u) * cos((2x + 1) * u * pi / 16).
export const DCT_COS = new Float64Array(64)
for (let u = 0; u < 8; u++) {
  const alpha = u === 0 ? Math.SQRT1_2 : 1
  for (let x = 0; x < 8; x++) {
    DCT_COS[u * 8 + x] = 0.5 * alpha * Math.cos(((2 * x + 1) * u * Math.PI) / 16)
  }
}

export function scaleQuantTable(base: Uint8Array, quality: number): Uint8Array {
  const q = Math.max(1, Math.min(100, Math.round(quality)))
  const scale = q < 50 ? Math.floor(5000 / q) : 200 - q * 2
  const out = new Uint8Array(64)
  for (let i = 0; i < 64; i++) {
    const v = Math.floor((base[ZIGZAG[i]] * scale + 50) / 100)
    out[i] = Math.max(1, Math.min(255, v))
  }
  return out
}

export class JpegWriter {
  private buf: Uint8Array
  private pos = 0
  private bitBuf = 0
  private bitCount = 0

  constructor(initialCapacity: number) {
    this.buf = new Uint8Array(Math.max(4096, initialCapacity))
  }

  private ensure(extra: number): void {
    if (this.pos + extra <= this.buf.length) {
      return
    }
    let nextLen = this.buf.length * 2
    while (nextLen < this.pos + extra) {
      nextLen *= 2
    }
    const next = new Uint8Array(nextLen)
    next.set(this.buf.subarray(0, this.pos))
    this.buf = next
  }

  writeByte(b: number): void {
    this.ensure(1)
    this.buf[this.pos++] = b & 0xff
  }

  writeBytes(bytes: Uint8Array | readonly number[]): void {
    this.ensure(bytes.length)
    for (let i = 0; i < bytes.length; i++) {
      this.buf[this.pos++] = bytes[i] & 0xff
    }
  }

  writeUint16(v: number): void {
    this.ensure(2)
    this.buf[this.pos++] = (v >>> 8) & 0xff
    this.buf[this.pos++] = v & 0xff
  }

  writeBits(code: number, length: number): void {
    this.bitBuf = (this.bitBuf << length) | (code & ((1 << length) - 1))
    this.bitCount += length
    while (this.bitCount >= 8) {
      this.bitCount -= 8
      const byte = (this.bitBuf >>> this.bitCount) & 0xff
      this.writeByte(byte)
      if (byte === 0xff) {
        this.writeByte(0x00)
      }
    }
  }

  flushBits(): void {
    if (this.bitCount > 0) {
      const pad = 8 - this.bitCount
      this.writeBits((1 << pad) - 1, pad)
    }
  }

  toUint8Array(): Uint8Array {
    return this.buf.subarray(0, this.pos)
  }
}
