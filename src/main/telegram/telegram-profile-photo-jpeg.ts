// Pure-Node PNG-to-JPEG conversion for Telegram static profile photos (InputProfilePhotoStatic requires .JPG).
import { TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES } from './telegram-bot-api'
import { decodePngRgbaAsync } from './telegram-png-decode'
import {
  DCT_COS,
  HUFF_AC_CHROMA,
  HUFF_AC_LUMA,
  HUFF_DC_CHROMA,
  HUFF_DC_LUMA,
  JpegWriter,
  scaleQuantTable,
  STD_AC_CHROMA_BITS,
  STD_AC_CHROMA_VALS,
  STD_AC_LUMA_BITS,
  STD_AC_LUMA_VALS,
  STD_CHROMA_QUANT,
  STD_DC_CHROMA_BITS,
  STD_DC_CHROMA_VALS,
  STD_DC_LUMA_BITS,
  STD_DC_LUMA_VALS,
  STD_LUMA_QUANT,
  ZIGZAG,
  type HuffmanLookup
} from './telegram-jpeg-tables'

const MAX_PROFILE_PHOTO_EDGE = 640
const MAX_SOURCE_EDGE = 2000
const DEFAULT_JPEG_QUALITY = 88

function bitCategory(v: number): number {
  let abs = v < 0 ? -v : v
  let n = 0
  while (abs > 0) {
    n++
    abs >>>= 1
  }
  return n
}

function encodeBlock(
  writer: JpegWriter,
  block: Float64Array,
  tmp: Float64Array,
  coeffs: Float64Array,
  quantZigzag: Uint8Array,
  dcHuff: HuffmanLookup,
  acHuff: HuffmanLookup,
  prevDc: number
): number {
  for (let y = 0; y < 8; y++) {
    const row = y * 8
    for (let u = 0; u < 8; u++) {
      const cu = u * 8
      let sum = 0
      for (let x = 0; x < 8; x++) {
        sum += block[row + x] * DCT_COS[cu + x]
      }
      tmp[row + u] = sum
    }
  }
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      const cv = v * 8
      let sum = 0
      for (let y = 0; y < 8; y++) {
        sum += tmp[y * 8 + u] * DCT_COS[cv + y]
      }
      coeffs[v * 8 + u] = sum
    }
  }

  const dc = Math.round(coeffs[0] / quantZigzag[0])
  const diff = dc - prevDc
  const dcCat = bitCategory(diff)
  writer.writeBits(dcHuff.codes[dcCat], dcHuff.lengths[dcCat])
  if (dcCat > 0) {
    writer.writeBits(diff < 0 ? diff + (1 << dcCat) - 1 : diff, dcCat)
  }

  let zeroRun = 0
  for (let k = 1; k < 64; k++) {
    const val = Math.round(coeffs[ZIGZAG[k]] / quantZigzag[k])
    if (val === 0) {
      zeroRun++
      continue
    }
    while (zeroRun >= 16) {
      writer.writeBits(acHuff.codes[0xf0], acHuff.lengths[0xf0])
      zeroRun -= 16
    }
    const cat = bitCategory(val)
    const sym = (zeroRun << 4) | cat
    writer.writeBits(acHuff.codes[sym], acHuff.lengths[sym])
    writer.writeBits(val < 0 ? val + (1 << cat) - 1 : val, cat)
    zeroRun = 0
  }
  if (zeroRun > 0) {
    writer.writeBits(acHuff.codes[0x00], acHuff.lengths[0x00])
  }
  return dc
}

function writeDqt(writer: JpegWriter, tableId: number, quantZigzag: Uint8Array): void {
  writer.writeBytes([0xff, 0xdb, 0x00, 0x43, tableId])
  writer.writeBytes(quantZigzag)
}

function writeDht(
  writer: JpegWriter,
  tableClassAndId: number,
  bits: Uint8Array,
  vals: Uint8Array
): void {
  writer.writeBytes([0xff, 0xc4])
  writer.writeUint16(2 + 1 + 16 + vals.length)
  writer.writeByte(tableClassAndId)
  writer.writeBytes(bits)
  writer.writeBytes(vals)
}

function downscaleRgbaIfNeeded(
  rgba: Uint8Array,
  width: number,
  height: number,
  maxEdge: number
): { width: number; height: number; rgba: Uint8Array } {
  if (width <= maxEdge && height <= maxEdge) {
    return { width, height, rgba }
  }
  const scale = maxEdge / Math.max(width, height)
  const dstW = Math.max(1, Math.round(width * scale))
  const dstH = Math.max(1, Math.round(height * scale))
  const out = new Uint8Array(dstW * dstH * 4)
  for (let y = 0; y < dstH; y++) {
    const sy = ((y + 0.5) * height) / dstH - 0.5
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(sy)))
    const y1 = Math.min(height - 1, y0 + 1)
    const fy = Math.max(0, sy - y0)
    for (let x = 0; x < dstW; x++) {
      const sx = ((x + 0.5) * width) / dstW - 0.5
      const x0 = Math.max(0, Math.min(width - 1, Math.floor(sx)))
      const x1 = Math.min(width - 1, x0 + 1)
      const fx = Math.max(0, sx - x0)
      const i00 = (y0 * width + x0) * 4
      const i10 = (y0 * width + x1) * 4
      const i01 = (y1 * width + x0) * 4
      const i11 = (y1 * width + x1) * 4
      const dst = (y * dstW + x) * 4
      for (let c = 0; c < 4; c++) {
        const top = rgba[i00 + c] * (1 - fx) + rgba[i10 + c] * fx
        const bot = rgba[i01 + c] * (1 - fx) + rgba[i11 + c] * fx
        out[dst + c] = Math.round(top * (1 - fy) + bot * fy)
      }
    }
  }
  return { width: dstW, height: dstH, rgba: out }
}

/** Encodes RGBA pixels into a baseline 4:4:4 JFIF JPEG, flattening transparency onto white. */
export function encodeRgbaToJpeg(
  width: number,
  height: number,
  rgba: Uint8Array,
  quality = DEFAULT_JPEG_QUALITY
): Uint8Array {
  if (width < 1 || height < 1 || rgba.length < width * height * 4) {
    throw new Error(`Invalid RGBA buffer for JPEG encoding: ${width}x${height}`)
  }
  const quantY = scaleQuantTable(STD_LUMA_QUANT, quality)
  const quantC = scaleQuantTable(STD_CHROMA_QUANT, quality)
  const writer = new JpegWriter(Math.ceil((width * height) / 2))

  // SOI + APP0 JFIF 1.1
  writer.writeBytes([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00
  ])
  writeDqt(writer, 0, quantY)
  writeDqt(writer, 1, quantC)

  // SOF0 baseline 8-bit 3-component 4:4:4
  writer.writeBytes([0xff, 0xc0, 0x00, 0x11, 0x08])
  writer.writeUint16(height)
  writer.writeUint16(width)
  writer.writeBytes([0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01])

  writeDht(writer, 0x00, STD_DC_LUMA_BITS, STD_DC_LUMA_VALS)
  writeDht(writer, 0x10, STD_AC_LUMA_BITS, STD_AC_LUMA_VALS)
  writeDht(writer, 0x01, STD_DC_CHROMA_BITS, STD_DC_CHROMA_VALS)
  writeDht(writer, 0x11, STD_AC_CHROMA_BITS, STD_AC_CHROMA_VALS)

  // SOS
  writer.writeBytes([
    0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00
  ])

  const yBlock = new Float64Array(64)
  const cbBlock = new Float64Array(64)
  const crBlock = new Float64Array(64)
  const tmp = new Float64Array(64)
  const coeffs = new Float64Array(64)
  let prevY = 0
  let prevCb = 0
  let prevCr = 0

  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let dy = 0; dy < 8; dy++) {
        const py = by + dy < height ? by + dy : height - 1
        const rowBase = py * width
        const blockRow = dy * 8
        for (let dx = 0; dx < 8; dx++) {
          const px = bx + dx < width ? bx + dx : width - 1
          const idx = (rowBase + px) * 4
          const a = rgba[idx + 3]
          let r = rgba[idx]
          let g = rgba[idx + 1]
          let b = rgba[idx + 2]
          if (a !== 255) {
            const inv = 255 - a
            r = Math.round((r * a + 255 * inv) / 255)
            g = Math.round((g * a + 255 * inv) / 255)
            b = Math.round((b * a + 255 * inv) / 255)
          }
          const bi = blockRow + dx
          yBlock[bi] = 0.299 * r + 0.587 * g + 0.114 * b - 128
          cbBlock[bi] = -0.168736 * r - 0.331264 * g + 0.5 * b
          crBlock[bi] = 0.5 * r - 0.418688 * g - 0.081312 * b
        }
      }
      prevY = encodeBlock(writer, yBlock, tmp, coeffs, quantY, HUFF_DC_LUMA, HUFF_AC_LUMA, prevY)
      prevCb = encodeBlock(
        writer,
        cbBlock,
        tmp,
        coeffs,
        quantC,
        HUFF_DC_CHROMA,
        HUFF_AC_CHROMA,
        prevCb
      )
      prevCr = encodeBlock(
        writer,
        crBlock,
        tmp,
        coeffs,
        quantC,
        HUFF_DC_CHROMA,
        HUFF_AC_CHROMA,
        prevCr
      )
    }
  }

  writer.flushBits()
  writer.writeBytes([0xff, 0xd9])
  return writer.toUint8Array()
}

function isJpegSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
}

/** Converts an Orca PNG (or passthrough JPEG) avatar to a Telegram-ready `.JPG`, or null if invalid. */
export async function convertAvatarToTelegramJpeg(
  imageBytes: Uint8Array
): Promise<Uint8Array | null> {
  if (imageBytes.byteLength === 0) {
    return null
  }
  if (isJpegSignature(imageBytes)) {
    return imageBytes.byteLength <= TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES ? imageBytes : null
  }
  const decoded = await decodePngRgbaAsync(imageBytes, MAX_SOURCE_EDGE)
  const sized = downscaleRgbaIfNeeded(
    decoded.rgba,
    decoded.width,
    decoded.height,
    MAX_PROFILE_PHOTO_EDGE
  )
  const jpeg = encodeRgbaToJpeg(sized.width, sized.height, sized.rgba)
  return jpeg.byteLength > 0 && jpeg.byteLength <= TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES ? jpeg : null
}
