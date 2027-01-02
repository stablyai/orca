import { unzlibSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_AVATAR_SIZE, MAX_BOT_AVATAR_BYTES, isBotAvatarImage } from '#shared/bot-avatar'
import { BOT_AVATAR_TOO_SMALL } from '#shared/bots/avatars/bot-avatar-square'
import { decodeBase64Bytes } from '#shared/text/base64-bytes'
import {
  avatarPngFromBlob,
  BotAvatarIntakeFailure
} from '@/components/bots/avatars/bot-avatar-intake'
import { convertAnimatedGifToApng } from './animated-bot-avatar'
import { BOT_AVATAR_ANIMATED_TOO_LARGE, encodeApng, isAnimatedPng } from './apng-encoder'

type SyntheticGifFrame = {
  left?: number
  top?: number
  width?: number
  height?: number
  delayCs: number
  disposal?: number
  transparentIndex?: number
  pixels: Uint8Array
}

// Encodes uncompressed LZW stream using clear codes so test fixtures are independent of gif-decoder.
function encodeUncompressedGifLzw(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clearCode = 1 << minCodeSize
  const eoiCode = clearCode + 1
  const codeSize = minCodeSize + 1
  const maxRun = (1 << codeSize) - eoiCode - 2

  const bytes: number[] = []
  let bitBuf = 0
  let bitCount = 0
  const emit = (code: number): void => {
    bitBuf |= code << bitCount
    bitCount += codeSize
    while (bitCount >= 8) {
      bytes.push(bitBuf & 0xff)
      bitBuf >>>= 8
      bitCount -= 8
    }
  }

  emit(clearCode)
  let sinceClear = 0
  for (let i = 0; i < indices.byteLength; i += 1) {
    emit(indices[i]!)
    sinceClear += 1
    if (sinceClear >= maxRun) {
      emit(clearCode)
      sinceClear = 0
    }
  }
  emit(eoiCode)
  if (bitCount > 0) {
    bytes.push(bitBuf & 0xff)
  }

  const subBlocks: number[] = []
  for (let offset = 0; offset < bytes.length; offset += 255) {
    const chunk = bytes.slice(offset, offset + 255)
    subBlocks.push(chunk.length, ...chunk)
  }
  subBlocks.push(0)
  return Uint8Array.from(subBlocks)
}

function buildGif(options: {
  width: number
  height: number
  palette: [number, number, number][]
  loopCount?: number
  frames: SyntheticGifFrame[]
}): Uint8Array<ArrayBuffer> {
  const tableSizeLog = Math.max(1, Math.ceil(Math.log2(Math.max(2, options.palette.length))))
  const tableCount = 1 << tableSizeLog
  const out: number[] = [
    0x47,
    0x49,
    0x46,
    0x38,
    0x39,
    0x61,
    options.width & 0xff,
    (options.width >> 8) & 0xff,
    options.height & 0xff,
    (options.height >> 8) & 0xff,
    0x80 | ((tableSizeLog - 1) & 0x07),
    0,
    0
  ]
  for (let i = 0; i < tableCount; i += 1) {
    const [r, g, b] = options.palette[i] ?? [0, 0, 0]
    out.push(r, g, b)
  }

  if (options.loopCount !== undefined) {
    out.push(
      0x21,
      0xff,
      11,
      ...Array.from('NETSCAPE2.0', (ch) => ch.charCodeAt(0)),
      3,
      1,
      options.loopCount & 0xff,
      (options.loopCount >> 8) & 0xff,
      0
    )
  }

  const minCodeSize = Math.max(2, tableSizeLog)
  for (const frame of options.frames) {
    const left = frame.left ?? 0
    const top = frame.top ?? 0
    const width = frame.width ?? options.width
    const height = frame.height ?? options.height
    const disposal = frame.disposal ?? 0
    const hasTrans = frame.transparentIndex !== undefined
    out.push(
      0x21,
      0xf9,
      4,
      ((disposal & 0x07) << 2) | (hasTrans ? 1 : 0),
      frame.delayCs & 0xff,
      (frame.delayCs >> 8) & 0xff,
      frame.transparentIndex ?? 0,
      0
    )
    out.push(
      0x2c,
      left & 0xff,
      (left >> 8) & 0xff,
      top & 0xff,
      (top >> 8) & 0xff,
      width & 0xff,
      (width >> 8) & 0xff,
      height & 0xff,
      (height >> 8) & 0xff,
      0,
      minCodeSize,
      ...encodeUncompressedGifLzw(frame.pixels, minCodeSize)
    )
  }
  out.push(0x3b)
  return new Uint8Array(out)
}

function unfilterPng(raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
  const rowBytes = width * bpp
  const out = new Uint8Array(height * rowBytes)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (rowBytes + 1)]!
    const srcRow = y * (rowBytes + 1) + 1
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
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      out[dstRow + x] = (raw[srcRow + x]! + pred) & 0xff
    }
  }
  return out
}

function decodeApngForTest(apng: Uint8Array): {
  width: number
  height: number
  colorType: number
  numFrames: number
  numPlays: number
  delays: [number, number][]
  frames: Uint8Array[]
} {
  const view = new DataView(apng.buffer, apng.byteOffset, apng.byteLength)
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 0
  let numFrames = 0
  let numPlays = 0
  let plte: Uint8Array | null = null
  let trns: Uint8Array | null = null
  const delays: [number, number][] = []
  const frames: Uint8Array[] = []
  let canvas = new Uint8Array(0)
  let currentFctl: { w: number; h: number; x: number; y: number } | null = null

  const applyFrameData = (compressed: Uint8Array): void => {
    const fctl = currentFctl!
    const bpp = colorType === 3 ? 1 : 4
    const pixels = unfilterPng(unzlibSync(compressed), fctl.w, fctl.h, bpp)
    for (let row = 0; row < fctl.h; row += 1) {
      for (let col = 0; col < fctl.w; col += 1) {
        const dst = ((fctl.y + row) * width + (fctl.x + col)) * 4
        if (colorType === 3) {
          const idx = pixels[row * fctl.w + col]!
          canvas[dst] = plte![idx * 3]!
          canvas[dst + 1] = plte![idx * 3 + 1]!
          canvas[dst + 2] = plte![idx * 3 + 2]!
          canvas[dst + 3] = trns && idx < trns.byteLength ? trns[idx]! : 255
        } else {
          const src = (row * fctl.w + col) * 4
          canvas[dst] = pixels[src]!
          canvas[dst + 1] = pixels[src + 1]!
          canvas[dst + 2] = pixels[src + 2]!
          canvas[dst + 3] = pixels[src + 3]!
        }
      }
    }
    frames.push(canvas.slice())
  }

  while (offset + 12 <= apng.byteLength) {
    const len = view.getUint32(offset)
    const type = String.fromCharCode(
      apng[offset + 4]!,
      apng[offset + 5]!,
      apng[offset + 6]!,
      apng[offset + 7]!
    )
    const payload = apng.subarray(offset + 8, offset + 8 + len)
    if (type === 'IHDR') {
      width = view.getUint32(offset + 8)
      height = view.getUint32(offset + 12)
      colorType = apng[offset + 17]!
      canvas = new Uint8Array(width * height * 4)
    } else if (type === 'acTL') {
      numFrames = view.getUint32(offset + 8)
      numPlays = view.getUint32(offset + 12)
    } else if (type === 'PLTE') {
      plte = payload
    } else if (type === 'tRNS') {
      trns = payload
    } else if (type === 'fcTL') {
      currentFctl = {
        w: view.getUint32(offset + 12),
        h: view.getUint32(offset + 16),
        x: view.getUint32(offset + 20),
        y: view.getUint32(offset + 24)
      }
      delays.push([view.getUint16(offset + 28), view.getUint16(offset + 30)])
    } else if (type === 'IDAT') {
      applyFrameData(payload)
    } else if (type === 'fdAT') {
      applyFrameData(payload.subarray(4))
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + len
  }

  return { width, height, colorType, numFrames, numPlays, delays, frames }
}

function pixelAt(rgba: Uint8Array, width: number, x: number, y: number): number[] {
  const i = (y * width + x) * 4
  return [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!, rgba[i + 3]!]
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('convertAnimatedGifToApng', () => {
  it('transcodes a multi-frame transparent GIF into a valid 512 px APNG with delays, loop count and alpha', () => {
    const f0 = new Uint8Array(128 * 128).fill(0)
    f0[0] = 1
    const f1 = new Uint8Array(128 * 128).fill(0)
    f1[127] = 2

    const gif = buildGif({
      width: 128,
      height: 128,
      palette: [
        [0, 0, 0],
        [255, 0, 0],
        [0, 255, 0]
      ],
      loopCount: 0,
      frames: [
        { delayCs: 8, disposal: 2, transparentIndex: 0, pixels: f0 },
        { delayCs: 0, disposal: 2, transparentIndex: 0, pixels: f1 }
      ]
    })

    const result = convertAnimatedGifToApng(gif)
    expect(result).not.toBeNull()
    const { apng } = result!
    expect(isBotAvatarImage(apng)).toBe(true)
    expect(isAnimatedPng(apng)).toBe(true)

    const decoded = decodeApngForTest(apng)
    expect(decoded.width).toBe(BOT_AVATAR_SIZE)
    expect(decoded.height).toBe(BOT_AVATAR_SIZE)
    expect(decoded.numFrames).toBe(2)
    expect(decoded.numPlays).toBe(0)
    expect(decoded.delays).toEqual([
      [8, 100],
      [10, 100]
    ])
    expect(pixelAt(decoded.frames[0]!, 512, 0, 0)).toEqual([255, 0, 0, 255])
    expect(pixelAt(decoded.frames[0]!, 512, 511, 0)).toEqual([0, 0, 0, 0])
    expect(pixelAt(decoded.frames[1]!, 512, 0, 0)).toEqual([0, 0, 0, 0])
    expect(pixelAt(decoded.frames[1]!, 512, 511, 0)).toEqual([0, 255, 0, 255])
  })

  it('honors none, restore-to-background and restore-to-previous disposals with 1:1 center cropping', () => {
    // 256x128 landscape GIF: center 128x128 crop spans x in [64, 192).
    const base = new Uint8Array(256 * 128).fill(1)
    const overlay = new Uint8Array(128 * 128).fill(2)
    const transparentOverlay = new Uint8Array(128 * 128).fill(0)
    const gif = buildGif({
      width: 256,
      height: 128,
      palette: [
        [0, 0, 0],
        [10, 20, 30],
        [200, 100, 50]
      ],
      loopCount: 3,
      frames: [
        // Frame 0 (disposal=1 keep): fills everything with [10,20,30].
        { delayCs: 5, disposal: 1, pixels: base },
        // Frame 1 (disposal=3 restore-to-previous): draws [200,100,50] over center crop.
        { left: 64, top: 0, width: 128, height: 128, delayCs: 5, disposal: 3, pixels: overlay },
        // Frame 2 (disposal=2 restore-to-background): transparent overlay leaves restored frame-0 color.
        {
          left: 64,
          top: 0,
          width: 128,
          height: 128,
          delayCs: 5,
          disposal: 2,
          transparentIndex: 0,
          pixels: transparentOverlay
        },
        // Frame 3: center crop was cleared to transparent by frame 2's disposal=2.
        {
          left: 64,
          top: 0,
          width: 128,
          height: 128,
          delayCs: 5,
          disposal: 1,
          transparentIndex: 0,
          pixels: transparentOverlay
        }
      ]
    })

    const result = convertAnimatedGifToApng(gif)!
    const decoded = decodeApngForTest(result.apng)
    expect(decoded.numFrames).toBe(4)
    expect(decoded.numPlays).toBe(3)
    expect(pixelAt(decoded.frames[0]!, 512, 256, 256)).toEqual([10, 20, 30, 255])
    expect(pixelAt(decoded.frames[1]!, 512, 256, 256)).toEqual([200, 100, 50, 255])
    expect(pixelAt(decoded.frames[2]!, 512, 256, 256)).toEqual([10, 20, 30, 255])
    expect(pixelAt(decoded.frames[3]!, 512, 256, 256)).toEqual([0, 0, 0, 0])
  })

  it('returns null for single-frame GIFs and non-GIF bytes so static images keep existing behavior', () => {
    const singleFrameGif = buildGif({
      width: 128,
      height: 128,
      palette: [
        [0, 0, 0],
        [255, 255, 255]
      ],
      frames: [{ delayCs: 10, pixels: new Uint8Array(128 * 128).fill(1) }]
    })

    expect(convertAnimatedGifToApng(singleFrameGif)).toBeNull()
    expect(
      convertAnimatedGifToApng(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))
    ).toBeNull()
  })

  it('rejects undersized and corrupt animated GIFs instead of flattening them', async () => {
    const smallGif = buildGif({
      width: 64,
      height: 64,
      palette: [
        [0, 0, 0],
        [255, 0, 0]
      ],
      frames: [
        { delayCs: 10, pixels: new Uint8Array(64 * 64).fill(0) },
        { delayCs: 10, pixels: new Uint8Array(64 * 64).fill(1) }
      ]
    })
    expect(() => convertAnimatedGifToApng(smallGif)).toThrow(BOT_AVATAR_TOO_SMALL)
    await expect(avatarPngFromBlob(new Blob([smallGif], { type: 'image/gif' }))).rejects.toEqual(
      new BotAvatarIntakeFailure('too_small')
    )

    const validGif = buildGif({
      width: 128,
      height: 128,
      palette: [
        [0, 0, 0],
        [255, 0, 0]
      ],
      frames: [
        { delayCs: 10, pixels: new Uint8Array(128 * 128).fill(0) },
        { delayCs: 10, pixels: new Uint8Array(128 * 128).fill(1) }
      ]
    })
    const truncated = validGif.slice(0, Math.floor(validGif.byteLength / 2))
    expect(() => convertAnimatedGifToApng(truncated)).toThrow('bot_avatar_invalid')
    await expect(avatarPngFromBlob(new Blob([truncated], { type: 'image/gif' }))).rejects.toEqual(
      new BotAvatarIntakeFailure('type')
    )
  })
})

describe('encodeApng size budget and avatarPngFromBlob APNG intake', () => {
  it('quantizes multi-color animations to PLTE+tRNS to fit maxBytes and rejects when still too large', () => {
    const size = 64
    const makeNoisyFrame = (seedStart: number): Uint8Array => {
      const rgba = new Uint8Array(size * size * 4)
      let seed = seedStart >>> 0
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const i = (y * size + x) * 4
          if (x === 0 && y === 0) {
            continue
          }
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
          rgba[i] = (seed >>> 24) & 0xff
          rgba[i + 1] = (seed >>> 16) & 0xff
          rgba[i + 2] = (seed >>> 8) & 0xff
          rgba[i + 3] = 255
        }
      }
      return rgba
    }

    const frames = [
      { rgba: makeNoisyFrame(1), delayCs: 5 },
      { rgba: makeNoisyFrame(99991), delayCs: 5 }
    ]
    const fullRgba = encodeApng({
      width: size,
      height: size,
      loopCount: 0,
      frames,
      maxBytes: 1024 * 1024
    })
    expect(decodeApngForTest(fullRgba).colorType).toBe(6)

    // Tight budget below RGBA size forces the quantized palette path while preserving transparency.
    const quantized = encodeApng({
      width: size,
      height: size,
      loopCount: 0,
      frames,
      maxBytes: fullRgba.byteLength - 1
    })
    const decodedQuantized = decodeApngForTest(quantized)
    expect(decodedQuantized.colorType).toBe(3)
    expect(quantized.byteLength).toBeLessThan(fullRgba.byteLength)
    expect(pixelAt(decodedQuantized.frames[0]!, size, 0, 0)[3]).toBe(0)

    expect(() =>
      encodeApng({ width: size, height: size, loopCount: 0, frames, maxBytes: 64 })
    ).toThrow(BOT_AVATAR_ANIMATED_TOO_LARGE)
  })

  it('preserves qualifying APNG bytes verbatim, rejects corrupt payloads and rejects oversized APNGs through avatarPngFromBlob', async () => {
    const f0 = new Uint8Array(BOT_AVATAR_SIZE * BOT_AVATAR_SIZE * 4)
    const f1 = new Uint8Array(BOT_AVATAR_SIZE * BOT_AVATAR_SIZE * 4)
    f0[3] = 255
    f1[0] = 255
    f1[3] = 255
    const apng = encodeApng({
      width: BOT_AVATAR_SIZE,
      height: BOT_AVATAR_SIZE,
      loopCount: 0,
      frames: [
        { rgba: f0, delayCs: 5 },
        { rgba: f1, delayCs: 5 }
      ],
      maxBytes: MAX_BOT_AVATAR_BYTES
    })

    const fakeContext = {
      imageSmoothingQuality: 'high',
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({
        data: new Uint8ClampedArray(BOT_AVATAR_SIZE * BOT_AVATAR_SIZE * 4)
      })),
      canvas: { width: BOT_AVATAR_SIZE, height: BOT_AVATAR_SIZE }
    }
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => fakeContext
      })
    })
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: BOT_AVATAR_SIZE, height: BOT_AVATAR_SIZE, close: vi.fn() }))
    )

    const base64 = await avatarPngFromBlob(new Blob([new Uint8Array(apng)], { type: 'image/png' }))
    expect(Array.from(decodeBase64Bytes(base64))).toEqual(Array.from(apng))

    // Qualifying APNG header with corrupt image data fails decode with 'type'.
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new Error('decode failed')
      })
    )
    await expect(
      avatarPngFromBlob(new Blob([new Uint8Array(apng)], { type: 'image/png' }))
    ).rejects.toEqual(new BotAvatarIntakeFailure('type'))

    // An APNG over MAX_BOT_AVATAR_BYTES is rejected with animated_too_big instead of flattened.
    const oversizedPayload = new Uint8Array(MAX_BOT_AVATAR_BYTES + 1024)
    oversizedPayload.set(apng.subarray(0, apng.byteLength - 12), 0)
    const padLength = oversizedPayload.byteLength - apng.byteLength - 12
    const padOffset = apng.byteLength - 12
    const padView = new DataView(oversizedPayload.buffer)
    padView.setUint32(padOffset, padLength)
    oversizedPayload.set([0x66, 0x64, 0x41, 0x54], padOffset + 4)
    oversizedPayload.set(apng.subarray(apng.byteLength - 12), oversizedPayload.byteLength - 12)

    await expect(
      avatarPngFromBlob(new Blob([oversizedPayload], { type: 'image/png' }))
    ).rejects.toEqual(new BotAvatarIntakeFailure('animated_too_big'))
  })
})
