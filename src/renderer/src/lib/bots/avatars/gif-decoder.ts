// Pure TypeScript GIF87a/GIF89a decoder and streaming frame compositor for animated bot avatar transcoding.
import { BOT_AVATAR_ANIMATED_TOO_LARGE } from './apng-encoder'
import { collectGifSubBlocks, decodeGifLzw, skipGifSubBlocks } from './gif-lzw'

const MAX_GIF_DIMENSION = 4096
const MAX_GIF_PIXELS = 16 * 1024 * 1024
export const MAX_GIF_FRAMES = 256
const DEFAULT_ZERO_DELAY_CS = 10

const INTERLACE_STARTS = [0, 4, 2, 1] as const
const INTERLACE_STEPS = [8, 8, 4, 2] as const

type GifHeader = {
  width: number
  height: number
}

type DecodedGifSummary = {
  width: number
  height: number
  /** Raw GIF NETSCAPE2.0/ANIMEXTS1.0 loop count (0 = infinite, N > 0 = repeat N times), or null if absent. */
  loopCount: number | null
  frameCount: number
}

type ParsedGifScreen = {
  width: number
  height: number
  globalColorTable: Uint8Array | null
  next: number
}

type GraphicControl = {
  disposal: number
  delayCs: number
  hasTransparency: boolean
  transparentIndex: number
}

export function hasGifSignature(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  )
}

function readU16Le(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset + text.length > bytes.byteLength) {
    return false
  }
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) {
      return false
    }
  }
  return true
}

function parseGifScreen(bytes: Uint8Array): ParsedGifScreen {
  if (!hasGifSignature(bytes) || bytes.byteLength < 13) {
    throw new Error('bot_avatar_invalid')
  }
  const width = readU16Le(bytes, 6)
  const height = readU16Le(bytes, 8)
  if (width === 0 || height === 0) {
    throw new Error('bot_avatar_invalid')
  }
  const packed = bytes[10]!
  let offset = 13
  let globalColorTable: Uint8Array | null = null
  if ((packed & 0x80) !== 0) {
    const tableBytes = 3 * (1 << ((packed & 0x07) + 1))
    if (offset + tableBytes > bytes.byteLength) {
      throw new Error('bot_avatar_invalid')
    }
    globalColorTable = bytes.subarray(offset, offset + tableBytes)
    offset += tableBytes
  }
  return { width, height, globalColorTable, next: offset }
}

/**
 * Lightweight structural scan that counts image frames (capped at 2) without LZW decompression
 * or MAX_GIF_DIMENSION checks, so valid oversized single-frame GIFs can fall back to static canvas.
 * Throws `bot_avatar_invalid` on malformed or truncated GIF streams.
 */
export function probeGifFrameCount(bytes: Uint8Array): number {
  const screen = parseGifScreen(bytes)
  let offset = screen.next
  let frameCount = 0
  let sawTrailer = false

  while (offset < bytes.byteLength) {
    const introducer = bytes[offset++]!
    if (introducer === 0x3b) {
      sawTrailer = true
      break
    }
    if (introducer === 0x00) {
      continue
    }
    if (introducer === 0x21) {
      if (offset >= bytes.byteLength) {
        throw new Error('bot_avatar_invalid')
      }
      const label = bytes[offset++]!
      if (label === 0xf9) {
        if (offset + 6 > bytes.byteLength || bytes[offset] !== 4 || bytes[offset + 5] !== 0x00) {
          throw new Error('bot_avatar_invalid')
        }
        offset += 6
      } else {
        offset = skipGifSubBlocks(bytes, offset)
      }
      continue
    }
    if (introducer === 0x2c) {
      if (offset + 9 > bytes.byteLength) {
        throw new Error('bot_avatar_invalid')
      }
      const frameWidth = readU16Le(bytes, offset + 4)
      const frameHeight = readU16Le(bytes, offset + 6)
      const imagePacked = bytes[offset + 8]!
      offset += 9
      if (frameWidth === 0 || frameHeight === 0) {
        throw new Error('bot_avatar_invalid')
      }
      const hasLocalColorTable = (imagePacked & 0x80) !== 0
      if (hasLocalColorTable) {
        const lctBytes = 3 * (1 << ((imagePacked & 0x07) + 1))
        if (offset + lctBytes > bytes.byteLength) {
          throw new Error('bot_avatar_invalid')
        }
        offset += lctBytes
      }
      if ((!screen.globalColorTable && !hasLocalColorTable) || offset >= bytes.byteLength) {
        throw new Error('bot_avatar_invalid')
      }
      const minCodeSize = bytes[offset++]!
      if (minCodeSize < 2 || minCodeSize > 11) {
        throw new Error('bot_avatar_invalid')
      }
      offset = skipGifSubBlocks(bytes, offset)
      frameCount += 1
      if (frameCount >= 2) {
        return frameCount
      }
      continue
    }
    throw new Error('bot_avatar_invalid')
  }

  if (frameCount === 0 || !sawTrailer) {
    throw new Error('bot_avatar_invalid')
  }
  return frameCount
}

function clearRect(
  canvas: Uint8Array,
  canvasWidth: number,
  canvasHeight: number,
  left: number,
  top: number,
  width: number,
  height: number
): void {
  const x0 = Math.max(0, left)
  const y0 = Math.max(0, top)
  const x1 = Math.min(canvasWidth, left + width)
  const y1 = Math.min(canvasHeight, top + height)
  for (let y = y0; y < y1; y += 1) {
    const start = (y * canvasWidth + x0) * 4
    const end = (y * canvasWidth + x1) * 4
    canvas.fill(0, start, end)
  }
}

function readApplicationExtension(
  bytes: Uint8Array,
  start: number
): { next: number; loopCount: number | null } {
  let offset = start
  if (offset >= bytes.byteLength) {
    throw new Error('bot_avatar_invalid')
  }
  const appSize = bytes[offset++]!
  if (offset + appSize > bytes.byteLength) {
    throw new Error('bot_avatar_invalid')
  }
  const isNetscape =
    appSize === 11 &&
    (matchesAscii(bytes, offset, 'NETSCAPE2.0') || matchesAscii(bytes, offset, 'ANIMEXTS1.0'))
  offset += appSize
  let firstSubBlock = true
  let loopCount: number | null = null
  while (offset < bytes.byteLength) {
    const blockSize = bytes[offset++]!
    if (blockSize === 0) {
      return { next: offset, loopCount }
    }
    if (offset + blockSize > bytes.byteLength) {
      throw new Error('bot_avatar_invalid')
    }
    if (isNetscape && firstSubBlock && blockSize >= 3 && bytes[offset] === 1) {
      loopCount = readU16Le(bytes, offset + 1)
    }
    firstSubBlock = false
    offset += blockSize
  }
  throw new Error('bot_avatar_invalid')
}

function paintFramePixels(params: {
  canvas: Uint8Array
  canvasWidth: number
  canvasHeight: number
  left: number
  top: number
  frameWidth: number
  frameHeight: number
  interlaced: boolean
  indices: Uint8Array
  colorTable: Uint8Array
  gce: GraphicControl
}): void {
  const {
    canvas,
    canvasWidth,
    canvasHeight,
    left,
    top,
    frameWidth,
    frameHeight,
    interlaced,
    indices,
    colorTable,
    gce
  } = params
  let srcRow = 0
  const paintRow = (destLocalY: number): void => {
    const canvasY = top + destLocalY
    if (canvasY >= 0 && canvasY < canvasHeight) {
      const rowStart = srcRow * frameWidth
      for (let x = 0; x < frameWidth; x += 1) {
        const canvasX = left + x
        if (canvasX < 0 || canvasX >= canvasWidth) {
          continue
        }
        const colorIndex = indices[rowStart + x]!
        if (gce.hasTransparency && colorIndex === gce.transparentIndex) {
          continue
        }
        const rgbOffset = colorIndex * 3
        if (rgbOffset + 2 >= colorTable.byteLength) {
          continue
        }
        const dst = (canvasY * canvasWidth + canvasX) * 4
        canvas[dst] = colorTable[rgbOffset]!
        canvas[dst + 1] = colorTable[rgbOffset + 1]!
        canvas[dst + 2] = colorTable[rgbOffset + 2]!
        canvas[dst + 3] = 255
      }
    }
    srcRow += 1
  }

  if (interlaced) {
    for (let pass = 0; pass < 4; pass += 1) {
      for (let y = INTERLACE_STARTS[pass]!; y < frameHeight; y += INTERLACE_STEPS[pass]!) {
        paintRow(y)
      }
    }
  } else {
    for (let y = 0; y < frameHeight; y += 1) {
      paintRow(y)
    }
  }
}

/**
 * Decodes every frame of a GIF onto one reused full-canvas RGBA buffer, invoking `onFrame`
 * per composited frame so callers can crop/scale without retaining full-resolution history.
 */
export function decodeGifFrames(
  bytes: Uint8Array,
  options: {
    maxFrames?: number
    onHeader?: (header: GifHeader) => void
    onFrame: (rgba: Uint8Array, delayCs: number) => void
  }
): DecodedGifSummary {
  const screen = parseGifScreen(bytes)
  const { width, height, globalColorTable } = screen
  if (width > MAX_GIF_DIMENSION || height > MAX_GIF_DIMENSION || width * height > MAX_GIF_PIXELS) {
    throw new Error('bot_avatar_invalid')
  }

  options.onHeader?.({ width, height })
  const maxFrames = options.maxFrames ?? MAX_GIF_FRAMES
  const canvas = new Uint8Array(width * height * 4)
  let previousCanvas: Uint8Array | null = null
  let offset = screen.next
  let frameCount = 0
  let sawTrailer = false
  let loopCount: number | null = null
  let gce: GraphicControl = { disposal: 0, delayCs: 0, hasTransparency: false, transparentIndex: 0 }

  while (offset < bytes.byteLength) {
    const introducer = bytes[offset++]!
    if (introducer === 0x3b) {
      sawTrailer = true
      break
    }
    if (introducer === 0x00) {
      continue
    }
    if (introducer === 0x21) {
      if (offset >= bytes.byteLength) {
        throw new Error('bot_avatar_invalid')
      }
      const label = bytes[offset++]!
      if (label === 0xf9) {
        if (offset + 6 > bytes.byteLength || bytes[offset] !== 4 || bytes[offset + 5] !== 0x00) {
          throw new Error('bot_avatar_invalid')
        }
        const gcePacked = bytes[offset + 1]!
        gce = {
          disposal: (gcePacked >> 2) & 0x07,
          hasTransparency: (gcePacked & 0x01) !== 0,
          delayCs: readU16Le(bytes, offset + 2),
          transparentIndex: bytes[offset + 4]!
        }
        offset += 6
      } else if (label === 0xff) {
        const app = readApplicationExtension(bytes, offset)
        offset = app.next
        if (app.loopCount !== null) {
          loopCount = app.loopCount
        }
      } else {
        offset = skipGifSubBlocks(bytes, offset)
      }
      continue
    }

    if (introducer === 0x2c) {
      if (frameCount >= maxFrames) {
        throw new Error(BOT_AVATAR_ANIMATED_TOO_LARGE)
      }
      if (offset + 9 > bytes.byteLength) {
        throw new Error('bot_avatar_invalid')
      }
      const left = readU16Le(bytes, offset)
      const top = readU16Le(bytes, offset + 2)
      const frameWidth = readU16Le(bytes, offset + 4)
      const frameHeight = readU16Le(bytes, offset + 6)
      const imagePacked = bytes[offset + 8]!
      offset += 9
      if (
        frameWidth === 0 ||
        frameHeight === 0 ||
        frameWidth > MAX_GIF_DIMENSION ||
        frameHeight > MAX_GIF_DIMENSION ||
        frameWidth * frameHeight > MAX_GIF_PIXELS
      ) {
        throw new Error('bot_avatar_invalid')
      }

      let colorTable = globalColorTable
      if ((imagePacked & 0x80) !== 0) {
        const lctBytes = 3 * (1 << ((imagePacked & 0x07) + 1))
        if (offset + lctBytes > bytes.byteLength) {
          throw new Error('bot_avatar_invalid')
        }
        colorTable = bytes.subarray(offset, offset + lctBytes)
        offset += lctBytes
      }
      if (!colorTable || offset >= bytes.byteLength) {
        throw new Error('bot_avatar_invalid')
      }

      const minCodeSize = bytes[offset++]!
      const { data: lzwData, next } = collectGifSubBlocks(bytes, offset)
      offset = next
      const indices = decodeGifLzw(lzwData, minCodeSize, frameWidth * frameHeight)

      if (gce.disposal === 3) {
        previousCanvas ??= new Uint8Array(canvas.byteLength)
        previousCanvas.set(canvas)
      }
      paintFramePixels({
        canvas,
        canvasWidth: width,
        canvasHeight: height,
        left,
        top,
        frameWidth,
        frameHeight,
        interlaced: (imagePacked & 0x40) !== 0,
        indices,
        colorTable,
        gce
      })

      options.onFrame(canvas, gce.delayCs === 0 ? DEFAULT_ZERO_DELAY_CS : gce.delayCs)
      frameCount += 1

      if (gce.disposal === 2) {
        clearRect(canvas, width, height, left, top, frameWidth, frameHeight)
      } else if (gce.disposal === 3 && previousCanvas) {
        canvas.set(previousCanvas)
      }
      gce = { disposal: 0, delayCs: 0, hasTransparency: false, transparentIndex: 0 }
      continue
    }

    throw new Error('bot_avatar_invalid')
  }

  if (frameCount === 0 || !sawTrailer) {
    throw new Error('bot_avatar_invalid')
  }
  return { width, height, loopCount, frameCount }
}
