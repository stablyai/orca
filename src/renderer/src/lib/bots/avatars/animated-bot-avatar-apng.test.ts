import { unzlibSync, zlibSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { BOT_AVATAR_SIZE, MAX_BOT_AVATAR_BYTES, isBotAvatarImage } from '#shared/bot-avatar'
import { BOT_AVATAR_TOO_SMALL } from '#shared/bots/avatars/bot-avatar-square'
import { convertAnimatedPngToApng } from './animated-bot-avatar'
import { BOT_AVATAR_ANIMATED_TOO_LARGE, crc32, encodeApng } from './apng-encoder'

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

function makeNoisyRgba(
  width: number,
  height: number,
  seedStart: number,
  transparentOrigin = false
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4)
  let seed = seedStart >>> 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4
      if (transparentOrigin && x === 0 && y === 0) {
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

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const buf = new Uint8Array(12 + data.byteLength)
  const view = new DataView(buf.buffer)
  view.setUint32(0, data.byteLength)
  for (let i = 0; i < 4; i += 1) {
    buf[4 + i] = type.charCodeAt(i)
  }
  buf.set(data, 8)
  view.setUint32(8 + data.byteLength, crc32(buf.subarray(4, 8 + data.byteLength)))
  return buf
}

function findChunkOffset(png: Uint8Array, targetType: string): number {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  let offset = 8
  while (offset + 12 <= png.byteLength) {
    const len = view.getUint32(offset)
    const type = String.fromCharCode(
      png[offset + 4]!,
      png[offset + 5]!,
      png[offset + 6]!,
      png[offset + 7]!
    )
    if (type === targetType) {
      return offset
    }
    offset += 12 + len
  }
  return -1
}

function rewriteChunkCrc(png: Uint8Array, chunkOffset: number): void {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const len = view.getUint32(chunkOffset)
  view.setUint32(chunkOffset + 8 + len, crc32(png.subarray(chunkOffset + 4, chunkOffset + 8 + len)))
}

describe('convertAnimatedPngToApng and encodeApng', () => {
  it('passes valid 512x512 APNG through verbatim and rejects corrupt fdAT, bad CRC, or mismatched frame count', () => {
    const f0 = new Uint8Array(BOT_AVATAR_SIZE * BOT_AVATAR_SIZE * 4)
    const f1 = new Uint8Array(BOT_AVATAR_SIZE * BOT_AVATAR_SIZE * 4)
    f0[3] = 255
    f1[0] = 255
    f1[3] = 255
    const validApng = encodeApng({
      width: BOT_AVATAR_SIZE,
      height: BOT_AVATAR_SIZE,
      loopCount: 0,
      frames: [
        { rgba: f0, delayNum: 5 },
        { rgba: f1, delayNum: 5 }
      ],
      maxBytes: MAX_BOT_AVATAR_BYTES
    })

    expect(convertAnimatedPngToApng(validApng)!.apng).toBe(validApng)

    // Corrupt fdAT CRC -> rejected.
    const badCrc = validApng.slice()
    const fdatOffset = findChunkOffset(badCrc, 'fdAT')
    badCrc[fdatOffset + 12] ^= 0xff
    expect(() => convertAnimatedPngToApng(badCrc)).toThrow('bot_avatar_invalid')

    // Valid CRC on corrupt zlib payload inside fdAT -> rejected.
    const badZlib = validApng.slice()
    badZlib[fdatOffset + 13] ^= 0xff
    rewriteChunkCrc(badZlib, fdatOffset)
    expect(() => convertAnimatedPngToApng(badZlib)).toThrow('bot_avatar_invalid')

    // Mismatched acTL.num_frames (claims 3 when only 2 frames exist) -> rejected.
    const wrongCount = validApng.slice()
    const actlOffset = findChunkOffset(wrongCount, 'acTL')
    new DataView(wrongCount.buffer).setUint32(actlOffset + 8, 3)
    rewriteChunkCrc(wrongCount, actlOffset)
    expect(() => convertAnimatedPngToApng(wrongCount)).toThrow('bot_avatar_invalid')
  })

  it('rejects a 4 MiB zlib decompression bomb inside a 128x128 APNG fdAT frame', () => {
    const size = 128
    const ihdr = new Uint8Array(13)
    new DataView(ihdr.buffer).setUint32(0, size)
    new DataView(ihdr.buffer).setUint32(4, size)
    ihdr[8] = 8
    ihdr[9] = 6
    const actl = new Uint8Array(8)
    new DataView(actl.buffer).setUint32(0, 2)
    const makeFctl = (seq: number): Uint8Array => {
      const buf = new Uint8Array(26)
      const v = new DataView(buf.buffer)
      v.setUint32(0, seq)
      v.setUint32(4, size)
      v.setUint32(8, size)
      v.setUint16(20, 5)
      v.setUint16(22, 100)
      return buf
    }
    // Frame 0: valid 128x128 RGBA8 scanlines (65,664 bytes).
    const validIdat = zlibSync(new Uint8Array(size * (1 + size * 4)))
    // Frame 1: 4 MiB zero-filled zlib bomb (~4 KB compressed) exceeding expected 65,664 bytes.
    const bombZlib = zlibSync(new Uint8Array(4 * 1024 * 1024))
    const fdat = new Uint8Array(4 + bombZlib.byteLength)
    new DataView(fdat.buffer).setUint32(0, 2)
    fdat.set(bombZlib, 4)

    const parts = [
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      makeChunk('IHDR', ihdr),
      makeChunk('acTL', actl),
      makeChunk('fcTL', makeFctl(0)),
      makeChunk('IDAT', validIdat),
      makeChunk('fcTL', makeFctl(1)),
      makeChunk('fdAT', fdat),
      makeChunk('IEND', new Uint8Array(0))
    ]
    const bombApng = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0))
    let offset = 0
    for (const part of parts) {
      bombApng.set(part, offset)
      offset += part.byteLength
    }

    expect(() => convertAnimatedPngToApng(bombApng)).toThrow('bot_avatar_invalid')
  })

  it('scales non-512x512 square (256x256) and rectangular (400x300) APNGs to 512x512 while preserving animation', () => {
    const f0 = new Uint8Array(256 * 256 * 4)
    const f1 = new Uint8Array(256 * 256 * 4)
    for (let i = 0; i < 256 * 256 * 4; i += 4) {
      f0[i] = 20
      f0[i + 1] = 40
      f0[i + 2] = 60
      f0[i + 3] = 255
      f1[i] = 200
      f1[i + 1] = 100
      f1[i + 2] = 50
      f1[i + 3] = 255
    }
    const apng256 = encodeApng({
      width: 256,
      height: 256,
      loopCount: 2,
      frames: [
        { rgba: f0, delayNum: 7 },
        { rgba: f1, delayNum: 9 }
      ],
      maxBytes: MAX_BOT_AVATAR_BYTES
    })
    const resized256 = convertAnimatedPngToApng(apng256)!
    expect(isBotAvatarImage(resized256.apng)).toBe(true)
    const dec256 = decodeApngForTest(resized256.apng)
    expect(dec256.width).toBe(512)
    expect(dec256.height).toBe(512)
    expect(dec256.numFrames).toBe(2)
    expect(dec256.numPlays).toBe(2)
    expect(dec256.delays).toEqual([
      [7, 100],
      [9, 100]
    ])
    expect(pixelAt(dec256.frames[0]!, 512, 256, 256)).toEqual([20, 40, 60, 255])
    expect(pixelAt(dec256.frames[1]!, 512, 256, 256)).toEqual([200, 100, 50, 255])

    // 400x300 landscape APNG: center 300x300 crop spans x in [50, 350).
    const rect0 = new Uint8Array(400 * 300 * 4)
    const rect1 = new Uint8Array(400 * 300 * 4)
    for (let y = 0; y < 300; y += 1) {
      for (let x = 0; x < 400; x += 1) {
        const i = (y * 400 + x) * 4
        const inCenter = x >= 50 && x < 350
        rect0[i] = inCenter ? 10 : 250
        rect0[i + 1] = inCenter ? 180 : 0
        rect0[i + 2] = 30
        rect0[i + 3] = 255
        rect1[i] = inCenter ? 220 : 0
        rect1[i + 1] = inCenter ? 30 : 250
        rect1[i + 2] = 90
        rect1[i + 3] = 255
      }
    }
    const apngRect = encodeApng({
      width: 400,
      height: 300,
      loopCount: 0,
      frames: [
        { rgba: rect0, delayNum: 6 },
        { rgba: rect1, delayNum: 6 }
      ],
      maxBytes: MAX_BOT_AVATAR_BYTES
    })
    const resizedRect = convertAnimatedPngToApng(apngRect)!
    expect(isBotAvatarImage(resizedRect.apng)).toBe(true)
    const decRect = decodeApngForTest(resizedRect.apng)
    expect(decRect.width).toBe(512)
    expect(decRect.height).toBe(512)
    expect(decRect.numFrames).toBe(2)
    expect(pixelAt(decRect.frames[0]!, 512, 256, 256)).toEqual([10, 180, 30, 255])
    expect(pixelAt(decRect.frames[1]!, 512, 256, 256)).toEqual([220, 30, 90, 255])

    // Undersized 64x64 APNG is rejected with BOT_AVATAR_TOO_SMALL.
    const apng64 = encodeApng({
      width: 64,
      height: 64,
      loopCount: 0,
      frames: [
        { rgba: new Uint8Array(64 * 64 * 4).fill(255), delayNum: 5 },
        { rgba: new Uint8Array(64 * 64 * 4), delayNum: 5 }
      ],
      maxBytes: MAX_BOT_AVATAR_BYTES
    })
    expect(() => convertAnimatedPngToApng(apng64)).toThrow(BOT_AVATAR_TOO_SMALL)
  })

  it('quantizes multi-color animations to PLTE+tRNS to fit maxBytes and rejects when still too large', () => {
    const size = 64
    const frames = [
      { rgba: makeNoisyRgba(size, size, 1, true), delayNum: 5 },
      { rgba: makeNoisyRgba(size, size, 99991, true), delayNum: 5 }
    ]
    const fullRgba = encodeApng({
      width: size,
      height: size,
      loopCount: 0,
      frames,
      maxBytes: 1024 * 1024
    })
    expect(decodeApngForTest(fullRgba).colorType).toBe(6)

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
})
