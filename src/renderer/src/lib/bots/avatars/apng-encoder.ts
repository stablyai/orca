// APNG inspection and compact spec-compliant APNG encoding (RGBA and indexed PLTE+tRNS with dirty rects).
import { zlibSync } from 'fflate'
import {
  buildQuantizedPalette,
  extractExactPalette,
  mapExactIndexed,
  mapQuantizedIndexed,
  type ApngFrameInput,
  type ApngPalette,
  type ApngRect
} from './apng-palette'

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const COLOR_TYPE_PALETTE = 3
const COLOR_TYPE_RGBA = 6
const APNG_DISPOSE_OP_NONE = 0
const APNG_BLEND_OP_SOURCE = 0
const DEFAULT_QUANTIZED_PALETTE_SIZES = [256, 128, 64, 32] as const

export const BOT_AVATAR_ANIMATED_TOO_LARGE = 'bot_avatar_animated_too_large'

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.byteLength; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

export function readU32Be(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset]! << 24) >>> 0) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  )
}

export function readU16Be(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!
}

function writeU32Be(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff
  target[offset + 1] = (value >>> 16) & 0xff
  target[offset + 2] = (value >>> 8) & 0xff
  target[offset + 3] = value & 0xff
}

function writeU16Be(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 8) & 0xff
  target[offset + 1] = value & 0xff
}

export function chunkType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!
  )
}

/** True when `bytes` is a structurally valid multi-frame APNG (`acTL` with `num_frames > 1`). */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 33) {
    return false
  }
  for (let i = 0; i < PNG_SIGNATURE.byteLength; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return false
    }
  }
  let offset = 8
  let numFrames = 0
  let hasFctl = false
  let hasFdat = false
  while (offset + 12 <= bytes.byteLength) {
    const length = readU32Be(bytes, offset)
    const end = offset + 12 + length
    if (end > bytes.byteLength) {
      return false
    }
    const type = chunkType(bytes, offset + 4)
    if (type === 'acTL') {
      if (length !== 8) {
        return false
      }
      numFrames = readU32Be(bytes, offset + 8)
    } else if (type === 'fcTL') {
      hasFctl = true
    } else if (type === 'fdAT') {
      hasFdat = true
    } else if (type === 'IEND') {
      return numFrames > 1 && hasFctl && hasFdat
    }
    offset = end
  }
  return false
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.byteLength)
  writeU32Be(chunk, 0, data.byteLength)
  for (let i = 0; i < 4; i += 1) {
    chunk[4 + i] = type.charCodeAt(i)
  }
  chunk.set(data, 8)
  writeU32Be(chunk, 8 + data.byteLength, crc32(chunk.subarray(4, 8 + data.byteLength)))
  return chunk
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) {
    return a
  }
  return pb <= pc ? b : c
}

function filterScanlines(raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
  const rowBytes = width * bpp
  const out = new Uint8Array(height * (rowBytes + 1))
  const candidates = [
    new Uint8Array(rowBytes),
    new Uint8Array(rowBytes),
    new Uint8Array(rowBytes),
    new Uint8Array(rowBytes),
    new Uint8Array(rowBytes)
  ]

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * rowBytes
    const prevOffset = (y - 1) * rowBytes
    let bestFilter = 0
    let bestScore = Infinity

    for (let f = 0; f < 5; f += 1) {
      const buf = candidates[f]!
      let score = 0
      for (let x = 0; x < rowBytes; x += 1) {
        const cur = raw[rowOffset + x]!
        const a = x >= bpp ? raw[rowOffset + x - bpp]! : 0
        const b = y > 0 ? raw[prevOffset + x]! : 0
        const c = x >= bpp && y > 0 ? raw[prevOffset + x - bpp]! : 0
        let predicted = 0
        if (f === 1) {
          predicted = a
        } else if (f === 2) {
          predicted = b
        } else if (f === 3) {
          predicted = (a + b) >>> 1
        } else if (f === 4) {
          predicted = paethPredictor(a, b, c)
        }
        const diff = (cur - predicted) & 0xff
        buf[x] = diff
        score += diff < 128 ? diff : 256 - diff
      }
      if (score < bestScore) {
        bestScore = score
        bestFilter = f
      }
    }

    const outOffset = y * (rowBytes + 1)
    out[outOffset] = bestFilter
    out.set(candidates[bestFilter]!, outOffset + 1)
  }
  return out
}

function findDirtyRect(
  prev: Uint8Array,
  next: Uint8Array,
  width: number,
  height: number
): ApngRect {
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4
    for (let x = 0; x < width; x += 1) {
      const i = row + x * 4
      if (
        prev[i] !== next[i] ||
        prev[i + 1] !== next[i + 1] ||
        prev[i + 2] !== next[i + 2] ||
        prev[i + 3] !== next[i + 3]
      ) {
        if (x < minX) {
          minX = x
        }
        if (x > maxX) {
          maxX = x
        }
        if (y < minY) {
          minY = y
        }
        if (y > maxY) {
          maxY = y
        }
      }
    }
  }
  if (maxX < minX) {
    return { x: 0, y: 0, width: 1, height: 1 }
  }
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
}

function cropRgbaRect(rgba: Uint8Array, width: number, rect: ApngRect): Uint8Array {
  if (
    rect.x === 0 &&
    rect.y === 0 &&
    rect.width === width &&
    rect.height * width * 4 === rgba.byteLength
  ) {
    return rgba
  }
  const out = new Uint8Array(rect.width * rect.height * 4)
  for (let row = 0; row < rect.height; row += 1) {
    const src = ((rect.y + row) * width + rect.x) * 4
    out.set(rgba.subarray(src, src + rect.width * 4), row * rect.width * 4)
  }
  return out
}

function assembleApng(input: {
  width: number
  height: number
  loopCount: number
  colorType: number
  palette: ApngPalette | null
  frames: readonly { rect: ApngRect; delayNum: number; delayDen: number; raw: Uint8Array }[]
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
}): Uint8Array {
  const bpp = input.colorType === COLOR_TYPE_PALETTE ? 1 : 4
  const chunks: Uint8Array[] = [PNG_SIGNATURE]

  const ihdr = new Uint8Array(13)
  writeU32Be(ihdr, 0, input.width)
  writeU32Be(ihdr, 4, input.height)
  ihdr[8] = 8
  ihdr[9] = input.colorType
  chunks.push(makeChunk('IHDR', ihdr))

  const actl = new Uint8Array(8)
  writeU32Be(actl, 0, input.frames.length)
  writeU32Be(actl, 4, input.loopCount)
  chunks.push(makeChunk('acTL', actl))

  if (input.palette) {
    chunks.push(makeChunk('PLTE', input.palette.rgb))
    if (input.palette.alpha) {
      chunks.push(makeChunk('tRNS', input.palette.alpha))
    }
  }

  let seq = 0
  for (let i = 0; i < input.frames.length; i += 1) {
    const frame = input.frames[i]!
    const fctl = new Uint8Array(26)
    writeU32Be(fctl, 0, seq++)
    writeU32Be(fctl, 4, frame.rect.width)
    writeU32Be(fctl, 8, frame.rect.height)
    writeU32Be(fctl, 12, frame.rect.x)
    writeU32Be(fctl, 16, frame.rect.y)
    writeU16Be(fctl, 20, Math.min(0xffff, Math.max(0, Math.trunc(frame.delayNum))))
    writeU16Be(fctl, 22, Math.min(0xffff, Math.max(0, Math.trunc(frame.delayDen))))
    fctl[24] = APNG_DISPOSE_OP_NONE
    fctl[25] = APNG_BLEND_OP_SOURCE
    chunks.push(makeChunk('fcTL', fctl))

    const filtered = filterScanlines(frame.raw, frame.rect.width, frame.rect.height, bpp)
    const compressed = zlibSync(filtered, { level: input.level })
    if (i === 0) {
      chunks.push(makeChunk('IDAT', compressed))
    } else {
      const fdat = new Uint8Array(4 + compressed.byteLength)
      writeU32Be(fdat, 0, seq++)
      fdat.set(compressed, 4)
      chunks.push(makeChunk('fdAT', fdat))
    }
  }

  chunks.push(makeChunk('IEND', new Uint8Array(0)))

  let total = 0
  for (const chunk of chunks) {
    total += chunk.byteLength
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/** Encodes multi-frame RGBA data as an APNG within `maxBytes`, throwing BOT_AVATAR_ANIMATED_TOO_LARGE if it cannot fit. */
export function encodeApng(input: {
  width: number
  height: number
  loopCount: number
  frames: readonly ApngFrameInput[]
  maxBytes: number
  /** Skip full RGBA and try tighter quantized palettes directly (used when recompressing for paired hosts). */
  preferCompact?: boolean
  paletteSizes?: readonly number[]
}): Uint8Array {
  const rects: ApngRect[] = [{ x: 0, y: 0, width: input.width, height: input.height }]
  for (let i = 1; i < input.frames.length; i += 1) {
    rects.push(
      findDirtyRect(input.frames[i - 1]!.rgba, input.frames[i]!.rgba, input.width, input.height)
    )
  }

  const paletteSizes = input.paletteSizes ?? DEFAULT_QUANTIZED_PALETTE_SIZES
  const exact = extractExactPalette(input.frames)
  if (exact) {
    const indexedFrames = input.frames.map((frame, i) => ({
      rect: rects[i]!,
      delayNum: frame.delayNum,
      delayDen: frame.delayDen ?? 100,
      raw: mapExactIndexed(frame.rgba, input.width, rects[i]!, exact.colorToIndex)
    }))
    const encoded = assembleApng({
      width: input.width,
      height: input.height,
      loopCount: input.loopCount,
      colorType: COLOR_TYPE_PALETTE,
      palette: exact.palette,
      frames: indexedFrames,
      level: 6
    })
    if (encoded.byteLength <= input.maxBytes) {
      return encoded
    }
    const maxCompressed = assembleApng({
      width: input.width,
      height: input.height,
      loopCount: input.loopCount,
      colorType: COLOR_TYPE_PALETTE,
      palette: exact.palette,
      frames: indexedFrames,
      level: 9
    })
    if (maxCompressed.byteLength <= input.maxBytes) {
      return maxCompressed
    }
  } else if (!input.preferCompact) {
    const rgbaFrames = input.frames.map((frame, i) => ({
      rect: rects[i]!,
      delayNum: frame.delayNum,
      delayDen: frame.delayDen ?? 100,
      raw: cropRgbaRect(frame.rgba, input.width, rects[i]!)
    }))
    const rgbaEncoded = assembleApng({
      width: input.width,
      height: input.height,
      loopCount: input.loopCount,
      colorType: COLOR_TYPE_RGBA,
      palette: null,
      frames: rgbaFrames,
      level: 6
    })
    if (rgbaEncoded.byteLength <= input.maxBytes) {
      return rgbaEncoded
    }
  }

  for (const maxEntries of paletteSizes) {
    if (exact && maxEntries >= exact.palette.count) {
      continue
    }
    const quantized = buildQuantizedPalette(input.frames, maxEntries)
    const quantizedFrames = input.frames.map((frame, i) => ({
      rect: rects[i]!,
      delayNum: frame.delayNum,
      delayDen: frame.delayDen ?? 100,
      raw: mapQuantizedIndexed(
        frame.rgba,
        input.width,
        rects[i]!,
        quantized.hasTransparent,
        quantized.lut
      )
    }))
    const quantizedEncoded = assembleApng({
      width: input.width,
      height: input.height,
      loopCount: input.loopCount,
      colorType: COLOR_TYPE_PALETTE,
      palette: quantized.palette,
      frames: quantizedFrames,
      level: 9
    })
    if (quantizedEncoded.byteLength <= input.maxBytes) {
      return quantizedEncoded
    }
  }

  throw new Error(BOT_AVATAR_ANIMATED_TOO_LARGE)
}
