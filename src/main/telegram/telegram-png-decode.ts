// Async 8-bit PNG decoder using libuv's zlib threadpool (no main-thread blocking inflateSync).
import { promisify } from 'node:util'
import { inflate } from 'node:zlib'

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const CHANNELS_BY_COLOR_TYPE: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
const inflateAsync = promisify(inflate)

export type DecodedPngRgba = { width: number; height: number; rgba: Uint8Array }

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
    throw new Error('Truncated PNG image data')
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

/** Decodes a bounded 8-bit non-interlaced PNG into tightly packed RGBA bytes asynchronously. */
export async function decodePngRgbaAsync(
  bytes: Uint8Array,
  maxEdge: number
): Promise<DecodedPngRgba> {
  if (bytes.length < 33 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) {
    throw new Error('Invalid PNG signature or truncated header')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0
  let height = 0
  let colorType = 0
  let palette: Uint8Array | null = null
  let trns: Uint8Array | null = null
  const idats: Uint8Array[] = []
  let idatTotal = 0
  let seenIhdr = false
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
      if (length !== 13) {
        throw new Error('Invalid PNG: malformed IHDR length')
      }
      width = view.getUint32(start, false)
      height = view.getUint32(start + 4, false)
      const bitDepth = bytes[start + 8]
      colorType = bytes[start + 9]
      if (
        bitDepth !== 8 ||
        bytes[start + 10] !== 0 ||
        bytes[start + 11] !== 0 ||
        bytes[start + 12] !== 0
      ) {
        throw new Error(`Unsupported PNG encoding (bitDepth=${bitDepth})`)
      }
      if (width < 1 || height < 1 || width > maxEdge || height > maxEdge) {
        throw new Error(`PNG dimensions out of bounds: ${width}x${height}`)
      }
      seenIhdr = true
    } else if (type === 0x504c5445) {
      palette = bytes.subarray(start, end)
    } else if (type === 0x74524e53) {
      trns = bytes.subarray(start, end)
    } else if (type === 0x49444154) {
      idats.push(bytes.subarray(start, end))
      idatTotal += length
    } else if (type === 0x49454e44) {
      seenIend = true
      break
    }
    offset = end + 4
  }

  if (!seenIhdr || !seenIend || idats.length === 0) {
    throw new Error('Invalid PNG: missing required chunks')
  }
  const bpp = CHANNELS_BY_COLOR_TYPE[colorType]
  if (bpp === undefined) {
    throw new Error(`Unsupported PNG color type: ${colorType}`)
  }
  const compressed = idats.length === 1 ? idats[0] : Buffer.concat(idats, idatTotal)
  const raw = await inflateAsync(compressed, { maxOutputLength: (width * bpp + 1) * height })
  const unfiltered = unfilterScanlines(raw, width, height, bpp)
  return { width, height, rgba: expandToRgba(unfiltered, width * height, colorType, palette, trns) }
}
