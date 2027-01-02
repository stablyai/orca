// PNG zlib decompression, scanline unfiltering, Adam7 deinterlacing, and RGBA8 conversion.
import { unzlibSync } from 'fflate'
import { readU16Be } from './apng-encoder'

const MAX_PNG_DIMENSION = 4096
const MAX_PNG_PIXELS = 16 * 1024 * 1024
const ADAM7_X_START = [0, 4, 0, 2, 0, 1, 0] as const
const ADAM7_Y_START = [0, 0, 4, 0, 2, 0, 1] as const
const ADAM7_X_STEP = [8, 8, 4, 4, 2, 2, 1] as const
const ADAM7_Y_STEP = [8, 8, 8, 4, 4, 2, 2] as const

export type PngIhdr = {
  width: number
  height: number
  bitDepth: number
  colorType: number
  interlace: number
}

function channelsForColorType(colorType: number): number {
  switch (colorType) {
    case 0:
    case 3:
      return 1
    case 2:
      return 3
    case 4:
      return 2
    case 6:
      return 4
    default:
      return 0
  }
}

export function isValidPngBitDepth(colorType: number, bitDepth: number): boolean {
  if (colorType === 0) {
    return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 || bitDepth === 16
  }
  if (colorType === 3) {
    return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8
  }
  if (colorType === 2 || colorType === 4 || colorType === 6) {
    return bitDepth === 8 || bitDepth === 16
  }
  return false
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

function unfilterPass(
  raw: Uint8Array,
  rawOffset: number,
  width: number,
  height: number,
  bitsPerPixel: number
): { unfiltered: Uint8Array; nextOffset: number } {
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8)
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8))
  const expected = height * (rowBytes + 1)
  if (rawOffset + expected > raw.byteLength) {
    throw new Error('bot_avatar_invalid')
  }
  const out = new Uint8Array(height * rowBytes)
  for (let y = 0; y < height; y += 1) {
    const srcStart = rawOffset + y * (rowBytes + 1)
    const filter = raw[srcStart]!
    if (filter > 4) {
      throw new Error('bot_avatar_invalid')
    }
    const srcRow = srcStart + 1
    const dstRow = y * rowBytes
    const prevRow = (y - 1) * rowBytes
    for (let x = 0; x < rowBytes; x += 1) {
      const a = x >= bpp ? out[dstRow + x - bpp]! : 0
      const b = y > 0 ? out[prevRow + x]! : 0
      const c = x >= bpp && y > 0 ? out[prevRow + x - bpp]! : 0
      let pred = 0
      if (filter === 1) {
        pred = a
      } else if (filter === 2) {
        pred = b
      } else if (filter === 3) {
        pred = (a + b) >>> 1
      } else if (filter === 4) {
        pred = paethPredictor(a, b, c)
      }
      out[dstRow + x] = (raw[srcRow + x]! + pred) & 0xff
    }
  }
  return { unfiltered: out, nextOffset: rawOffset + expected }
}

function readSubByteSample(
  row: Uint8Array,
  rowOffset: number,
  x: number,
  bitDepth: number
): number {
  const pixelsPerByte = 8 / bitDepth
  const byte = row[rowOffset + Math.floor(x / pixelsPerByte)]!
  const shift = 8 - bitDepth * ((x % pixelsPerByte) + 1)
  return (byte >> shift) & ((1 << bitDepth) - 1)
}

function decodePassToRgba(params: {
  unfiltered: Uint8Array
  passWidth: number
  passHeight: number
  frameRgba: Uint8Array
  frameWidth: number
  xStart: number
  yStart: number
  xStep: number
  yStep: number
  ihdr: PngIhdr
  plte: Uint8Array | null
  trns: Uint8Array | null
}): void {
  const {
    unfiltered,
    passWidth,
    passHeight,
    frameRgba,
    frameWidth,
    xStart,
    yStart,
    xStep,
    yStep,
    ihdr,
    plte,
    trns
  } = params
  const { colorType, bitDepth } = ihdr
  const channels = channelsForColorType(colorType)
  const rowBytes = Math.ceil((passWidth * channels * bitDepth) / 8)
  const grayScale = bitDepth < 8 ? 255 / ((1 << bitDepth) - 1) : 1
  const trnsGray = colorType === 0 && trns && trns.byteLength === 2 ? readU16Be(trns, 0) : -1
  const trnsR = colorType === 2 && trns && trns.byteLength === 6 ? readU16Be(trns, 0) : -1
  const trnsG = colorType === 2 && trns && trns.byteLength === 6 ? readU16Be(trns, 2) : -1
  const trnsB = colorType === 2 && trns && trns.byteLength === 6 ? readU16Be(trns, 4) : -1
  const plteCount = plte ? plte.byteLength / 3 : 0

  for (let py = 0; py < passHeight; py += 1) {
    const rowOffset = py * rowBytes
    const dy = yStart + py * yStep
    for (let px = 0; px < passWidth; px += 1) {
      const dx = xStart + px * xStep
      const dst = (dy * frameWidth + dx) * 4
      if (colorType === 3) {
        const idx =
          bitDepth < 8
            ? readSubByteSample(unfiltered, rowOffset, px, bitDepth)
            : unfiltered[rowOffset + px]!
        if (!plte || idx >= plteCount) {
          throw new Error('bot_avatar_invalid')
        }
        frameRgba[dst] = plte[idx * 3]!
        frameRgba[dst + 1] = plte[idx * 3 + 1]!
        frameRgba[dst + 2] = plte[idx * 3 + 2]!
        frameRgba[dst + 3] = trns && idx < trns.byteLength ? trns[idx]! : 255
      } else if (colorType === 6) {
        const step = bitDepth === 16 ? 2 : 1
        const src = rowOffset + px * 4 * step
        frameRgba[dst] = unfiltered[src]!
        frameRgba[dst + 1] = unfiltered[src + step]!
        frameRgba[dst + 2] = unfiltered[src + step * 2]!
        frameRgba[dst + 3] = unfiltered[src + step * 3]!
      } else if (colorType === 2) {
        if (bitDepth === 8) {
          const src = rowOffset + px * 3
          const r = unfiltered[src]!
          const g = unfiltered[src + 1]!
          const b = unfiltered[src + 2]!
          frameRgba[dst] = r
          frameRgba[dst + 1] = g
          frameRgba[dst + 2] = b
          frameRgba[dst + 3] = r === trnsR && g === trnsG && b === trnsB ? 0 : 255
        } else {
          const src = rowOffset + px * 6
          const r16 = readU16Be(unfiltered, src)
          const g16 = readU16Be(unfiltered, src + 2)
          const b16 = readU16Be(unfiltered, src + 4)
          frameRgba[dst] = r16 >> 8
          frameRgba[dst + 1] = g16 >> 8
          frameRgba[dst + 2] = b16 >> 8
          frameRgba[dst + 3] = r16 === trnsR && g16 === trnsG && b16 === trnsB ? 0 : 255
        }
      } else if (colorType === 0) {
        const sample =
          bitDepth < 8
            ? readSubByteSample(unfiltered, rowOffset, px, bitDepth)
            : bitDepth === 8
              ? unfiltered[rowOffset + px]!
              : readU16Be(unfiltered, rowOffset + px * 2)
        const v =
          bitDepth < 8 ? Math.round(sample * grayScale) : bitDepth === 16 ? sample >> 8 : sample
        frameRgba[dst] = v
        frameRgba[dst + 1] = v
        frameRgba[dst + 2] = v
        frameRgba[dst + 3] = sample === trnsGray ? 0 : 255
      } else {
        const src = rowOffset + px * (bitDepth === 16 ? 4 : 2)
        const v = unfiltered[src]!
        frameRgba[dst] = v
        frameRgba[dst + 1] = v
        frameRgba[dst + 2] = v
        frameRgba[dst + 3] = unfiltered[src + (bitDepth === 16 ? 2 : 1)]!
      }
    }
  }
}

function concatBuffers(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) {
    return parts[0]!
  }
  let total = 0
  for (const part of parts) {
    total += part.byteLength
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

function computeExpectedScanlineBytes(
  width: number,
  height: number,
  bitsPerPixel: number,
  interlace: number
): number {
  if (interlace === 0) {
    return height * (1 + Math.ceil((width * bitsPerPixel) / 8))
  }
  let total = 0
  for (let pass = 0; pass < 7; pass += 1) {
    const passWidth = Math.ceil((width - ADAM7_X_START[pass]!) / ADAM7_X_STEP[pass]!)
    const passHeight = Math.ceil((height - ADAM7_Y_START[pass]!) / ADAM7_Y_STEP[pass]!)
    if (passWidth > 0 && passHeight > 0) {
      total += passHeight * (1 + Math.ceil((passWidth * bitsPerPixel) / 8))
    }
  }
  return total
}

/** Decompresses, unfilters, validates exact scanline length, and decodes one PNG/APNG frame to RGBA8. */
export function decodeCompressedPngFrame(params: {
  chunks: readonly Uint8Array[]
  width: number
  height: number
  ihdr: PngIhdr
  plte: Uint8Array | null
  trns: Uint8Array | null
}): Uint8Array {
  const { chunks, width, height, ihdr, plte, trns } = params
  if (
    chunks.length === 0 ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_PNG_DIMENSION ||
    height > MAX_PNG_DIMENSION ||
    width * height > MAX_PNG_PIXELS
  ) {
    throw new Error('bot_avatar_invalid')
  }
  const bitsPerPixel = channelsForColorType(ihdr.colorType) * ihdr.bitDepth
  if (bitsPerPixel <= 0) {
    throw new Error('bot_avatar_invalid')
  }
  const expectedBytes = computeExpectedScanlineBytes(width, height, bitsPerPixel, ihdr.interlace)
  let inflated: Uint8Array
  try {
    // Allocate expectedBytes + 1 so over-long streams do not silently truncate at exact length.
    inflated = unzlibSync(concatBuffers(chunks), { out: new Uint8Array(expectedBytes + 1) })
  } catch {
    throw new Error('bot_avatar_invalid')
  }
  if (inflated.byteLength !== expectedBytes) {
    throw new Error('bot_avatar_invalid')
  }
  const frameRgba = new Uint8Array(width * height * 4)

  if (ihdr.interlace === 0) {
    const { unfiltered, nextOffset } = unfilterPass(inflated, 0, width, height, bitsPerPixel)
    if (nextOffset !== inflated.byteLength) {
      throw new Error('bot_avatar_invalid')
    }
    decodePassToRgba({
      unfiltered,
      passWidth: width,
      passHeight: height,
      frameRgba,
      frameWidth: width,
      xStart: 0,
      yStart: 0,
      xStep: 1,
      yStep: 1,
      ihdr,
      plte,
      trns
    })
    return frameRgba
  }

  let offset = 0
  for (let pass = 0; pass < 7; pass += 1) {
    const passWidth = Math.ceil((width - ADAM7_X_START[pass]!) / ADAM7_X_STEP[pass]!)
    const passHeight = Math.ceil((height - ADAM7_Y_START[pass]!) / ADAM7_Y_STEP[pass]!)
    if (passWidth <= 0 || passHeight <= 0) {
      continue
    }
    const result = unfilterPass(inflated, offset, passWidth, passHeight, bitsPerPixel)
    offset = result.nextOffset
    decodePassToRgba({
      unfiltered: result.unfiltered,
      passWidth,
      passHeight,
      frameRgba,
      frameWidth: width,
      xStart: ADAM7_X_START[pass]!,
      yStart: ADAM7_Y_START[pass]!,
      xStep: ADAM7_X_STEP[pass]!,
      yStep: ADAM7_Y_STEP[pass]!,
      ihdr,
      plte,
      trns
    })
  }
  if (offset !== inflated.byteLength) {
    throw new Error('bot_avatar_invalid')
  }
  return frameRgba
}
