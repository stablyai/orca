import { describe, expect, it } from 'vitest'
import { BOT_AVATAR_SIZE, MAX_BOT_AVATAR_BYTES } from '#shared/bot-avatar'
import { processAnimatedAvatar, recompressAnimatedApng } from './animated-bot-avatar'
import { decodeApngFrames } from './apng-decoder'
import { chunkType, crc32, encodeApng, isAnimatedPng, readU16Be, readU32Be } from './apng-encoder'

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

function insertChunkBeforeIend(png: Uint8Array, extraChunk: Uint8Array): Uint8Array {
  let offset = 8
  while (offset + 12 <= png.byteLength) {
    const len = readU32Be(png, offset)
    if (chunkType(png, offset + 4) === 'IEND') {
      const merged = new Uint8Array(png.byteLength + extraChunk.byteLength)
      merged.set(png.subarray(0, offset), 0)
      merged.set(extraChunk, offset)
      merged.set(png.subarray(offset), offset + extraChunk.byteLength)
      return merged
    }
    offset += 12 + len
  }
  throw new Error('missing IEND')
}

function readFctlDelays(apng: Uint8Array): [number, number][] {
  const delays: [number, number][] = []
  let offset = 8
  while (offset + 12 <= apng.byteLength) {
    const len = readU32Be(apng, offset)
    const type = chunkType(apng, offset + 4)
    if (type === 'fcTL') {
      delays.push([readU16Be(apng, offset + 8 + 20), readU16Be(apng, offset + 8 + 22)])
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + len
  }
  return delays
}

describe('animated APNG fidelity regressions', () => {
  it('tries lossless exact palette before lossy quantization when recompressing bloated APNGs for paired hosts', () => {
    const pixelBytes = BOT_AVATAR_SIZE * BOT_AVATAR_SIZE * 4
    const f0 = new Uint8Array(pixelBytes)
    const f1 = new Uint8Array(pixelBytes)
    for (let i = 0; i < pixelBytes; i += 4) {
      f0[i] = 255
      f0[i + 1] = 0
      f0[i + 2] = 0
      f0[i + 3] = 127
      f1[i] = 10
      f1[i + 1] = 200
      f1[i + 2] = 60
      f1[i + 3] = 255
    }
    const baseApng = encodeApng({
      width: BOT_AVATAR_SIZE,
      height: BOT_AVATAR_SIZE,
      loopCount: 0,
      frames: [
        { rgba: f0, delayNum: 10, delayDen: 100 },
        { rgba: f1, delayNum: 10, delayDen: 100 }
      ],
      maxBytes: MAX_BOT_AVATAR_BYTES
    })
    const padding = new Uint8Array(600_000).fill(0x41)
    padding[0] = 0x70 // "p\0AAA..." valid tEXt keyword separator
    padding[1] = 0x00
    const bloatedApng = insertChunkBeforeIend(baseApng, makeChunk('tEXt', padding))
    expect(bloatedApng.byteLength).toBeGreaterThan(600_000)

    const recompressed = recompressAnimatedApng(bloatedApng, 438_000)
    expect(recompressed.byteLength).toBeLessThanOrEqual(438_000)
    expect(isAnimatedPng(recompressed)).toBe(true)

    const decodedFrames: Uint8Array[] = []
    decodeApngFrames(recompressed, {
      onFrame: (rgba) => {
        decodedFrames.push(rgba.slice())
      }
    })
    expect(decodedFrames.length).toBe(2)
    expect(Array.from(decodedFrames[0]!.subarray(0, 4))).toEqual([255, 0, 0, 127])
  })

  it('preserves exact fractional delay_num/delay_den (60fps and long delays) when resizing APNGs', () => {
    const f0 = new Uint8Array(128 * 128 * 4)
    const f1 = new Uint8Array(128 * 128 * 4)
    for (let i = 0; i < 128 * 128 * 4; i += 4) {
      f0[i] = 30
      f0[i + 1] = 120
      f0[i + 2] = 240
      f0[i + 3] = 255
      f1[i] = 240
      f1[i + 1] = 80
      f1[i + 2] = 40
      f1[i + 3] = 255
    }
    const source128 = encodeApng({
      width: 128,
      height: 128,
      loopCount: 0,
      frames: [
        { rgba: f0, delayNum: 1, delayDen: 60 },
        { rgba: f1, delayNum: 1000, delayDen: 1 }
      ],
      maxBytes: MAX_BOT_AVATAR_BYTES
    })

    const processed = processAnimatedAvatar(source128)
    expect(processed).not.toBeNull()
    expect(readFctlDelays(processed!.apng)).toEqual([
      [1, 60],
      [1000, 1]
    ])
  })

  it('preserves translucent alpha channels via tRNS during 4D RGBA lossy palette quantization', () => {
    const size = 64
    const makeFrame = (shift: number): Uint8Array => {
      const rgba = new Uint8Array(size * size * 4)
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const i = (y * size + x) * 4
          if (y < 8 && x < 8) {
            // Pure transparent region (alpha = 0).
            continue
          }
          if (y < 16 && x < 32) {
            // Semi-transparent region (alpha = 64).
            rgba[i] = 220
            rgba[i + 1] = 40
            rgba[i + 2] = 60
            rgba[i + 3] = 64
          } else if (y < 24 && x < 32) {
            // Semi-transparent region (alpha = 128).
            rgba[i] = 40
            rgba[i + 1] = 210
            rgba[i + 2] = 90
            rgba[i + 3] = 128
          } else {
            // >300 distinct opaque RGB colors to force lossy quantization.
            rgba[i] = (x * 4 + shift) & 0xff
            rgba[i + 1] = (y * 4 + shift * 3) & 0xff
            rgba[i + 2] = ((x * 7 + y * 5 + shift) & 0xff) | 0x01
            rgba[i + 3] = 255
          }
        }
      }
      return rgba
    }

    const frames = [
      { rgba: makeFrame(0), delayNum: 5, delayDen: 100 },
      { rgba: makeFrame(17), delayNum: 5, delayDen: 100 }
    ]
    const quantized = encodeApng({
      width: size,
      height: size,
      loopCount: 0,
      frames,
      maxBytes: 64 * 1024,
      preferCompact: true
    })
    // IHDR colorType byte at offset 8 (sig) + 8 (IHDR header) + 9 = 25 must be 3 (PLTE).
    expect(quantized[25]).toBe(3)

    const decodedFrames: Uint8Array[] = []
    decodeApngFrames(quantized, {
      onFrame: (rgba) => {
        decodedFrames.push(rgba.slice())
      }
    })
    const frame0 = decodedFrames[0]!
    const alphaAt = (x: number, y: number): number => frame0[(y * size + x) * 4 + 3]!

    expect(alphaAt(0, 0)).toBe(0)
    expect(alphaAt(4, 10)).toBeGreaterThanOrEqual(48)
    expect(alphaAt(4, 10)).toBeLessThanOrEqual(80)
    expect(alphaAt(4, 20)).toBeGreaterThanOrEqual(112)
    expect(alphaAt(4, 20)).toBeLessThanOrEqual(144)
    expect(alphaAt(40, 40)).toBe(255)
  })
})
