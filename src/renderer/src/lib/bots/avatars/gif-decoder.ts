// Pure TypeScript GIF87a/GIF89a decoder and frame compositor for animated bot avatar transcoding.

const MAX_GIF_DIMENSION = 4096
const MAX_GIF_PIXELS = 16 * 1024 * 1024
const MAX_GIF_FRAMES = 512
const DEFAULT_ZERO_DELAY_CS = 10

const INTERLACE_STARTS = [0, 4, 2, 1] as const
const INTERLACE_STEPS = [8, 8, 4, 2] as const

type DecodedGifFrame = {
  rgba: Uint8Array
  /** Frame duration in centiseconds (1/100 s). */
  delayCs: number
}

type DecodedGif = {
  width: number
  height: number
  /** APNG-compatible loop count: 0 = infinite, 1 = play once, N = play N times. */
  loopCount: number
  frames: readonly DecodedGifFrame[]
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

function skipSubBlocks(bytes: Uint8Array, start: number): number {
  let offset = start
  while (offset < bytes.byteLength) {
    const size = bytes[offset++]!
    if (size === 0) {
      return offset
    }
    offset += size
    if (offset > bytes.byteLength) {
      throw new Error('bot_avatar_invalid')
    }
  }
  throw new Error('bot_avatar_invalid')
}

function collectSubBlocks(bytes: Uint8Array, start: number): { data: Uint8Array; next: number } {
  let offset = start
  let total = 0
  while (offset < bytes.byteLength) {
    const size = bytes[offset++]!
    if (size === 0) {
      const data = new Uint8Array(total)
      let read = start
      let write = 0
      while (true) {
        const blockSize = bytes[read++]!
        if (blockSize === 0) {
          break
        }
        data.set(bytes.subarray(read, read + blockSize), write)
        read += blockSize
        write += blockSize
      }
      return { data, next: offset }
    }
    total += size
    offset += size
    if (offset > bytes.byteLength) {
      throw new Error('bot_avatar_invalid')
    }
  }
  throw new Error('bot_avatar_invalid')
}

function decodeLzw(data: Uint8Array, minCodeSize: number, pixelCount: number): Uint8Array {
  if (minCodeSize < 2 || minCodeSize > 11) {
    throw new Error('bot_avatar_invalid')
  }
  const clearCode = 1 << minCodeSize
  const eoiCode = clearCode + 1
  const prefix = new Int16Array(4096)
  const suffix = new Uint8Array(4096)
  const stack = new Uint8Array(4096)
  const output = new Uint8Array(pixelCount)

  let codeSize = minCodeSize + 1
  let codeMask = (1 << codeSize) - 1
  let nextCode = eoiCode + 1
  let prevCode = -1
  let firstChar = 0

  let bitBuffer = 0
  let bitCount = 0
  let bytePos = 0
  let outPos = 0

  const readCode = (): number => {
    while (bitCount < codeSize) {
      if (bytePos >= data.byteLength) {
        throw new Error('bot_avatar_invalid')
      }
      bitBuffer |= data[bytePos++]! << bitCount
      bitCount += 8
    }
    const code = bitBuffer & codeMask
    bitBuffer >>>= codeSize
    bitCount -= codeSize
    return code
  }

  while (outPos < pixelCount) {
    const code = readCode()
    if (code === clearCode) {
      codeSize = minCodeSize + 1
      codeMask = (1 << codeSize) - 1
      nextCode = eoiCode + 1
      prevCode = -1
      continue
    }
    if (code === eoiCode) {
      break
    }
    if (prevCode === -1) {
      if (code >= clearCode) {
        throw new Error('bot_avatar_invalid')
      }
      output[outPos++] = code
      prevCode = code
      firstChar = code
      continue
    }

    let cur = code
    let stackTop = 0
    if (cur >= nextCode) {
      if (cur > nextCode) {
        throw new Error('bot_avatar_invalid')
      }
      stack[stackTop++] = firstChar
      cur = prevCode
    }
    while (cur >= clearCode) {
      if (stackTop >= 4096) {
        throw new Error('bot_avatar_invalid')
      }
      stack[stackTop++] = suffix[cur]!
      cur = prefix[cur]!
    }
    firstChar = cur
    stack[stackTop++] = firstChar

    while (stackTop > 0 && outPos < pixelCount) {
      output[outPos++] = stack[--stackTop]!
    }

    if (nextCode < 4096) {
      prefix[nextCode] = prevCode
      suffix[nextCode] = firstChar
      nextCode += 1
      if (nextCode > codeMask && codeSize < 12) {
        codeSize += 1
        codeMask = (1 << codeSize) - 1
      }
    }
    prevCode = code
  }

  if (outPos < pixelCount) {
    throw new Error('bot_avatar_invalid')
  }
  return output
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

type GraphicControl = {
  disposal: number
  delayCs: number
  hasTransparency: boolean
  transparentIndex: number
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

function readImageFrame(params: {
  bytes: Uint8Array
  start: number
  canvas: Uint8Array
  canvasWidth: number
  canvasHeight: number
  globalColorTable: Uint8Array | null
  gce: GraphicControl
}): { frame: DecodedGifFrame; next: number } {
  const { bytes, canvas, canvasWidth, canvasHeight, globalColorTable, gce } = params
  let offset = params.start
  if (offset + 9 > bytes.byteLength) {
    throw new Error('bot_avatar_invalid')
  }
  const left = readU16Le(bytes, offset)
  const top = readU16Le(bytes, offset + 2)
  const frameWidth = readU16Le(bytes, offset + 4)
  const frameHeight = readU16Le(bytes, offset + 6)
  const imagePacked = bytes[offset + 8]!
  offset += 9
  if (frameWidth === 0 || frameHeight === 0) {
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
  const { data: lzwData, next } = collectSubBlocks(bytes, offset)
  const indices = decodeLzw(lzwData, minCodeSize, frameWidth * frameHeight)
  const previous = gce.disposal === 3 ? canvas.slice() : null

  paintFramePixels({
    canvas,
    canvasWidth,
    canvasHeight,
    left,
    top,
    frameWidth,
    frameHeight,
    interlaced: (imagePacked & 0x40) !== 0,
    indices,
    colorTable,
    gce
  })

  const frame: DecodedGifFrame = {
    rgba: canvas.slice(),
    delayCs: gce.delayCs === 0 ? DEFAULT_ZERO_DELAY_CS : gce.delayCs
  }
  if (gce.disposal === 2) {
    clearRect(canvas, canvasWidth, canvasHeight, left, top, frameWidth, frameHeight)
  } else if (gce.disposal === 3 && previous) {
    canvas.set(previous)
  }
  return { frame, next }
}

/** Decodes every frame of a GIF into composited full-canvas RGBA buffers. Throws on malformed input. */
export function decodeGifFrames(bytes: Uint8Array): DecodedGif {
  if (!hasGifSignature(bytes) || bytes.byteLength < 13) {
    throw new Error('bot_avatar_invalid')
  }
  const width = readU16Le(bytes, 6)
  const height = readU16Le(bytes, 8)
  if (
    width === 0 ||
    height === 0 ||
    width > MAX_GIF_DIMENSION ||
    height > MAX_GIF_DIMENSION ||
    width * height > MAX_GIF_PIXELS
  ) {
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

  const canvas = new Uint8Array(width * height * 4)
  const frames: DecodedGifFrame[] = []
  let loopCount = 1
  let gce: GraphicControl = { disposal: 0, delayCs: 0, hasTransparency: false, transparentIndex: 0 }

  while (offset < bytes.byteLength) {
    const introducer = bytes[offset++]!
    if (introducer === 0x3b) {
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
        offset = skipSubBlocks(bytes, offset)
      }
      continue
    }

    if (introducer === 0x2c) {
      if (frames.length >= MAX_GIF_FRAMES) {
        throw new Error('bot_avatar_invalid')
      }
      const decoded = readImageFrame({
        bytes,
        start: offset,
        canvas,
        canvasWidth: width,
        canvasHeight: height,
        globalColorTable,
        gce
      })
      frames.push(decoded.frame)
      offset = decoded.next
      gce = { disposal: 0, delayCs: 0, hasTransparency: false, transparentIndex: 0 }
      continue
    }

    throw new Error('bot_avatar_invalid')
  }

  if (frames.length === 0) {
    throw new Error('bot_avatar_invalid')
  }
  return { width, height, loopCount, frames }
}
