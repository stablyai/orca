import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { MAX_STITCH_EDGE_PX, MAX_STITCH_PIXELS } from './cdp-screenshot-stitch-worker-protocol'

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const CHANNELS_BY_COLOR_TYPE: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

type DecodedRgbaImage = { width: number; height: number; rgba: Uint8Array }

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

function unfilterScanlines(
  raw: Uint8Array,
  width: number,
  height: number,
  bpp: number
): Uint8Array {
  const stride = width * bpp
  if (raw.length < (stride + 1) * height) {
    throw new Error(
      `Truncated PNG image data: expected ${(stride + 1) * height} bytes, got ${raw.length}`
    )
  }
  const pixels = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const src = y * (stride + 1)
    const dst = y * stride
    const prev = dst - stride
    const filter = raw[src]
    const data = src + 1
    if (filter === 0) {
      pixels.set(raw.subarray(data, data + stride), dst)
    } else if (filter >= 1 && filter <= 4) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? pixels[dst + i - bpp] : 0
        const up = y > 0 ? pixels[prev + i] : 0
        const pred =
          filter === 1
            ? left
            : filter === 2
              ? up
              : filter === 3
                ? (left + up) >>> 1
                : paeth(left, up, y > 0 && i >= bpp ? pixels[prev + i - bpp] : 0)
        pixels[dst + i] = (raw[data + i] + pred) & 0xff
      }
    } else {
      throw new Error(`Unsupported PNG scanline filter: ${filter}`)
    }
  }
  return pixels
}

function expandToRgba(
  pixels: Uint8Array,
  count: number,
  colorType: number,
  palette: Uint8Array | null,
  trns: Uint8Array | null
): Uint8Array {
  if (colorType === 6) {
    return pixels
  }
  const rgba = new Uint8Array(count * 4)
  if (colorType === 2) {
    for (let i = 0, s = 0, d = 0; i < count; i++, s += 3, d += 4) {
      rgba[d] = pixels[s]
      rgba[d + 1] = pixels[s + 1]
      rgba[d + 2] = pixels[s + 2]
      rgba[d + 3] = 255
    }
  } else if (colorType === 0 || colorType === 4) {
    const step = colorType === 4 ? 2 : 1
    for (let i = 0, s = 0, d = 0; i < count; i++, s += step, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = pixels[s]
      rgba[d + 3] = colorType === 4 ? pixels[s + 1] : 255
    }
  } else if (colorType === 3) {
    if (!palette) {
      throw new Error('Indexed PNG is missing PLTE chunk')
    }
    for (let i = 0, d = 0; i < count; i++, d += 4) {
      const idx = pixels[i]
      const p = idx * 3
      const inBounds = p + 2 < palette.length
      rgba[d] = inBounds ? palette[p] : 0
      rgba[d + 1] = inBounds ? palette[p + 1] : 0
      rgba[d + 2] = inBounds ? palette[p + 2] : 0
      rgba[d + 3] = trns && idx < trns.length ? trns[idx] : 255
    }
  }
  return rgba
}

const PNG_CHUNK_OVERHEAD = 12

function writePngChunk(out: Uint8Array, offset: number, type: string, data: Uint8Array): number {
  const chunk = out.subarray(offset, offset + PNG_CHUNK_OVERHEAD + data.length)
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i)
  }
  chunk.set(data, 8)
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)) >>> 0, false)
  return offset + chunk.length
}

type PngHeader = { width: number; height: number; colorType: number }

function readPngHeader(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  length: number
): PngHeader {
  if (length !== 13) {
    throw new Error('Invalid PNG: malformed IHDR length')
  }
  const width = view.getUint32(start, false)
  const height = view.getUint32(start + 4, false)
  const bitDepth = bytes[start + 8]
  if (
    bitDepth !== 8 ||
    bytes[start + 10] !== 0 ||
    bytes[start + 11] !== 0 ||
    bytes[start + 12] !== 0
  ) {
    throw new Error(`Unsupported PNG encoding (bitDepth=${bitDepth})`)
  }
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_STITCH_EDGE_PX ||
    height > MAX_STITCH_EDGE_PX ||
    width * height > MAX_STITCH_PIXELS
  ) {
    throw new Error(`PNG tile dimensions out of bounds: ${width}x${height}`)
  }
  return { width, height, colorType: bytes[start + 9] }
}

type PngChunks = {
  header: PngHeader
  palette: Uint8Array | null
  trns: Uint8Array | null
  idats: Uint8Array[]
}

function readPngChunks(bytes: Uint8Array): PngChunks {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let header: PngHeader | null = null
  let palette: Uint8Array | null = null
  let trns: Uint8Array | null = null
  const idats: Uint8Array[] = []
  let seenIend = false

  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset, false)
    const type = view.getUint32(offset + 4, false)
    const start = offset + 8
    const end = start + length
    if (end + 4 > bytes.length) {
      throw new Error('Invalid PNG: chunk extends past end of buffer')
    }
    if (type === 0x49484452) {
      header = readPngHeader(bytes, view, start, length)
    } else if (type === 0x504c5445) {
      palette = bytes.subarray(start, end)
    } else if (type === 0x74524e53) {
      trns = bytes.subarray(start, end)
    } else if (type === 0x49444154) {
      idats.push(bytes.subarray(start, end))
    } else if (type === 0x49454e44) {
      seenIend = true
      break
    }
    offset = end + 4
  }

  if (!header || !seenIend || idats.length === 0) {
    throw new Error('Invalid PNG: missing required chunks')
  }
  return { header, palette, trns, idats }
}

/** One chunk is used as it is, without a copy. */
function joinChunks(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) {
    return chunks[0]
  }
  let total = 0
  for (const chunk of chunks) {
    total += chunk.length
  }
  const joined = new Uint8Array(total)
  let cursor = 0
  for (const chunk of chunks) {
    joined.set(chunk, cursor)
    cursor += chunk.length
  }
  return joined
}

/** Decodes an 8-bit non-interlaced PNG buffer into tightly packed RGBA bytes. */
export function decodePngRgba(bytes: Uint8Array): DecodedRgbaImage {
  if (bytes.length < 33 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) {
    throw new Error('Invalid PNG signature or truncated header')
  }
  const { header, palette, trns, idats } = readPngChunks(bytes)
  const { width, height, colorType } = header
  const bpp = CHANNELS_BY_COLOR_TYPE[colorType]
  if (bpp === undefined) {
    throw new Error(`Unsupported PNG color type: ${colorType}`)
  }
  const raw = inflateSync(joinChunks(idats), { maxOutputLength: (width * bpp + 1) * height })
  const unfiltered = unfilterScanlines(raw, width, height, bpp)
  return { width, height, rgba: expandToRgba(unfiltered, width * height, colorType, palette, trns) }
}

/** Encodes tightly packed RGBA bytes to a standard 8-bit RGBA PNG. */
export function encodePngRgba(width: number, height: number, rgba: Uint8Array): Uint8Array {
  if (width < 1 || height < 1 || rgba.length < width * height * 4) {
    throw new Error(`Invalid RGBA image for PNG encoding: ${width}x${height}`)
  }
  const stride = width * 4
  const filtered = new Uint8Array((stride + 1) * height)
  // Filter type 1 (Sub) compresses UI screenshots sharply faster and smaller than filter 0.
  for (let y = 0; y < height; y++) {
    const src = y * stride
    const dst = y * (stride + 1)
    filtered[dst] = 1
    filtered.set(rgba.subarray(src, src + 4), dst + 1)
    for (let i = 4; i < stride; i++) {
      filtered[dst + 1 + i] = (rgba[src + i] - rgba[src + i - 4]) & 0xff
    }
  }
  const ihdrData = new Uint8Array(13)
  const ihdrView = new DataView(ihdrData.buffer)
  ihdrView.setUint32(0, width, false)
  ihdrView.setUint32(4, height, false)
  ihdrData[8] = 8
  ihdrData[9] = 6

  const idatData = deflateSync(filtered, { level: 3 })
  const out = new Uint8Array(
    PNG_SIGNATURE.length + 3 * PNG_CHUNK_OVERHEAD + ihdrData.length + idatData.length
  )
  out.set(PNG_SIGNATURE, 0)
  const idatOffset = writePngChunk(out, PNG_SIGNATURE.length, 'IHDR', ihdrData)
  const iendOffset = writePngChunk(out, idatOffset, 'IDAT', idatData)
  writePngChunk(out, iendOffset, 'IEND', new Uint8Array(0))
  return out
}
