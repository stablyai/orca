import { zlibSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_AVATAR_SIZE, MAX_BOT_AVATAR_BYTES } from '#shared/bot-avatar'
import { BOT_AVATAR_TOO_SMALL } from '#shared/bots/avatars/bot-avatar-square'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '#shared/remote-runtime/paired-request-budget'
import { decodeBase64Bytes } from '#shared/text/base64-bytes'
import { convertAnimatedGifToApng } from './animated-bot-avatar'
import { BOT_AVATAR_ANIMATED_TOO_LARGE, crc32, encodeApng, isAnimatedPng } from './apng-encoder'
import { pairedHostAvatarPng, squareAvatarPng } from './bot-avatar-upload'
import { BOT_AVATAR_ANIMATED_WEBP_UNSUPPORTED, isAnimatedWebp } from './webp-probe'

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)))
  }
  return btoa(chunks.join(''))
}

function makeNoisyRgba(width: number, height: number, seedStart: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4)
  let seed = seedStart >>> 0
  for (let i = 0; i < rgba.byteLength; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    rgba[i] = (seed >>> 24) & 0xff
    rgba[i + 1] = (seed >>> 16) & 0xff
    rgba[i + 2] = (seed >>> 8) & 0xff
    rgba[i + 3] = 255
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

function buildUncompressedTwoFrameApng(f0: Uint8Array, f1: Uint8Array): Uint8Array {
  const toScanlines = (rgba: Uint8Array): Uint8Array => {
    const out = new Uint8Array(BOT_AVATAR_SIZE * (BOT_AVATAR_SIZE * 4 + 1))
    for (let y = 0; y < BOT_AVATAR_SIZE; y += 1) {
      out.set(
        rgba.subarray(y * BOT_AVATAR_SIZE * 4, (y + 1) * BOT_AVATAR_SIZE * 4),
        y * (BOT_AVATAR_SIZE * 4 + 1) + 1
      )
    }
    return zlibSync(out, { level: 0 })
  }
  const ihdr = new Uint8Array(13)
  new DataView(ihdr.buffer).setUint32(0, BOT_AVATAR_SIZE)
  new DataView(ihdr.buffer).setUint32(4, BOT_AVATAR_SIZE)
  ihdr[8] = 8
  ihdr[9] = 6
  const actl = new Uint8Array(8)
  new DataView(actl.buffer).setUint32(0, 2)
  const fctl = (seq: number): Uint8Array => {
    const buf = new Uint8Array(26)
    const v = new DataView(buf.buffer)
    v.setUint32(0, seq)
    v.setUint32(4, BOT_AVATAR_SIZE)
    v.setUint32(8, BOT_AVATAR_SIZE)
    v.setUint16(20, 8)
    v.setUint16(22, 100)
    return buf
  }
  const c0 = toScanlines(f0)
  const c1 = toScanlines(f1)
  const fdat = new Uint8Array(4 + c1.byteLength)
  new DataView(fdat.buffer).setUint32(0, 2)
  fdat.set(c1, 4)
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk('IHDR', ihdr),
    makeChunk('acTL', actl),
    makeChunk('fcTL', fctl(0)),
    makeChunk('IDAT', c0),
    makeChunk('fcTL', fctl(1)),
    makeChunk('fdAT', fdat),
    makeChunk('IEND', new Uint8Array(0))
  ]
  const merged = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return merged
}

function buildTwoFrameGif(): Uint8Array<ArrayBuffer> {
  const bytes: number[] = []
  let bitBuf = 0
  let bitCount = 0
  const emit = (code: number): void => {
    bitBuf |= code << bitCount
    bitCount += 3
    while (bitCount >= 8) {
      bytes.push(bitBuf & 0xff)
      bitBuf >>>= 8
      bitCount -= 8
    }
  }
  const encodeSolid = (color: number): number[] => {
    bytes.length = 0
    bitBuf = 0
    bitCount = 0
    emit(4)
    emit(color)
    for (let i = 1; i < 128 * 128; i += 1) {
      emit(4)
      emit(color)
    }
    emit(5)
    if (bitCount > 0) {
      bytes.push(bitBuf & 0xff)
    }
    const subBlocks: number[] = []
    for (let off = 0; off < bytes.length; off += 255) {
      const chunk = bytes.slice(off, off + 255)
      subBlocks.push(chunk.length, ...chunk)
    }
    subBlocks.push(0)
    return subBlocks
  }
  return Uint8Array.from([
    0x47,
    0x49,
    0x46,
    0x38,
    0x39,
    0x61,
    128,
    0,
    128,
    0,
    0x80,
    0,
    0,
    0,
    0,
    0,
    255,
    0,
    0,
    0x21,
    0xf9,
    4,
    0,
    5,
    0,
    0,
    0,
    0x2c,
    0,
    0,
    0,
    0,
    128,
    0,
    128,
    0,
    0,
    2,
    ...encodeSolid(0),
    0x21,
    0xf9,
    4,
    0,
    5,
    0,
    0,
    0,
    0x2c,
    0,
    0,
    0,
    0,
    128,
    0,
    128,
    0,
    0,
    2,
    ...encodeSolid(1),
    0x3b
  ])
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('pairedHostAvatarPng and Web Worker orchestration', () => {
  it('recompresses oversized paired-host APNG without flattening and rejects when still over budget', async () => {
    const maxBase64 = PAIRED_REQUEST_PARAMS_MAX_BYTES - 1024
    const makeGradient = (shift: number): Uint8Array => {
      const rgba = new Uint8Array(BOT_AVATAR_SIZE * BOT_AVATAR_SIZE * 4)
      for (let y = 0; y < BOT_AVATAR_SIZE; y += 1) {
        for (let x = 0; x < BOT_AVATAR_SIZE; x += 1) {
          const i = (y * BOT_AVATAR_SIZE + x) * 4
          rgba[i] = (x + shift) & 0xff
          rgba[i + 1] = (y + shift * 2) & 0xff
          rgba[i + 2] = ((x ^ y) + shift * 3) & 0xff
          rgba[i + 3] = 255
        }
      }
      return rgba
    }

    const uncompressedBase64 = bytesToBase64(
      buildUncompressedTwoFrameApng(makeGradient(0), makeGradient(37))
    )
    expect(uncompressedBase64.length).toBeGreaterThan(maxBase64)

    const recompressed = await pairedHostAvatarPng(uncompressedBase64)
    expect(recompressed.length).toBeLessThanOrEqual(maxBase64)
    expect(isAnimatedPng(decodeBase64Bytes(recompressed))).toBe(true)

    // Uncompressible high-entropy 512x512 animated APNG must throw instead of flattening via canvas.
    const noisyApng = encodeApng({
      width: BOT_AVATAR_SIZE,
      height: BOT_AVATAR_SIZE,
      loopCount: 0,
      frames: [
        { rgba: makeNoisyRgba(BOT_AVATAR_SIZE, BOT_AVATAR_SIZE, 11), delayNum: 5 },
        { rgba: makeNoisyRgba(BOT_AVATAR_SIZE, BOT_AVATAR_SIZE, 22), delayNum: 5 },
        { rgba: makeNoisyRgba(BOT_AVATAR_SIZE, BOT_AVATAR_SIZE, 33), delayNum: 5 },
        { rgba: makeNoisyRgba(BOT_AVATAR_SIZE, BOT_AVATAR_SIZE, 44), delayNum: 5 },
        { rgba: makeNoisyRgba(BOT_AVATAR_SIZE, BOT_AVATAR_SIZE, 55), delayNum: 5 }
      ],
      maxBytes: MAX_BOT_AVATAR_BYTES
    })
    const noisyBase64 = bytesToBase64(noisyApng)
    expect(noisyBase64.length).toBeGreaterThan(maxBase64)
    await expect(pairedHostAvatarPng(noisyBase64)).rejects.toThrow(BOT_AVATAR_ANIMATED_TOO_LARGE)
  })

  it('offloads animated conversion to Web Worker, restores worker errors, terminates worker, and falls back without Worker', async () => {
    const gif = buildTwoFrameGif()

    // 1. Environment without Worker: falls back cleanly to synchronous path.
    vi.stubGlobal('Worker', undefined)
    const fallbackBase64 = await squareAvatarPng(new Blob([gif], { type: 'image/gif' }))
    expect(isAnimatedPng(decodeBase64Bytes(fallbackBase64))).toBe(true)

    // 2. Stubbed Worker returning success and error messages; terminate() must always run.
    let terminateCount = 0
    let replyMode: 'ok' | 'too_small' | 'too_large' = 'ok'
    const expectedApng = convertAnimatedGifToApng(gif)!

    class MockWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      onerror: ((event: ErrorEvent) => void) | null = null
      onmessageerror: (() => void) | null = null

      postMessage(): void {
        queueMicrotask(() => {
          if (replyMode === 'ok') {
            this.onmessage?.(
              new MessageEvent('message', {
                data: {
                  ok: true,
                  kind: 'process',
                  result: {
                    apng: expectedApng.apng.slice(),
                    firstFrameRgba: expectedApng.firstFrameRgba.slice()
                  }
                }
              })
            )
          } else if (replyMode === 'too_small') {
            this.onmessage?.(
              new MessageEvent('message', { data: { ok: false, message: BOT_AVATAR_TOO_SMALL } })
            )
          } else {
            this.onmessage?.(
              new MessageEvent('message', {
                data: { ok: false, message: BOT_AVATAR_ANIMATED_TOO_LARGE }
              })
            )
          }
        })
      }

      terminate(): void {
        terminateCount += 1
      }
    }

    vi.stubGlobal('Worker', MockWorker)

    replyMode = 'ok'
    const workerBase64 = await squareAvatarPng(new Blob([gif], { type: 'image/gif' }))
    expect(Array.from(decodeBase64Bytes(workerBase64))).toEqual(Array.from(expectedApng.apng))
    expect(terminateCount).toBe(1)

    replyMode = 'too_small'
    await expect(squareAvatarPng(new Blob([gif], { type: 'image/gif' }))).rejects.toThrow(
      BOT_AVATAR_TOO_SMALL
    )
    expect(terminateCount).toBe(2)

    replyMode = 'too_large'
    await expect(squareAvatarPng(new Blob([gif], { type: 'image/gif' }))).rejects.toThrow(
      BOT_AVATAR_ANIMATED_TOO_LARGE
    )
    expect(terminateCount).toBe(3)
  })

  it('rejects animated WebP (VP8X animation bit or ANIM chunk) before canvas decode while allowing static VP8X', async () => {
    const buildWebp = (chunks: [string, Uint8Array][]): Uint8Array<ArrayBuffer> => {
      const payloadSize =
        4 + chunks.reduce((sum, [, data]) => sum + 8 + data.byteLength + (data.byteLength & 1), 0)
      const out = new Uint8Array(8 + payloadSize)
      const view = new DataView(out.buffer)
      out.set([0x52, 0x49, 0x46, 0x46], 0)
      view.setUint32(4, payloadSize, true)
      out.set([0x57, 0x45, 0x42, 0x50], 8)
      let offset = 12
      for (const [fourCc, data] of chunks) {
        for (let i = 0; i < 4; i += 1) {
          out[offset + i] = fourCc.charCodeAt(i)
        }
        view.setUint32(offset + 4, data.byteLength, true)
        out.set(data, offset + 8)
        offset += 8 + data.byteLength + (data.byteLength & 1)
      }
      return out
    }

    const createImageBitmapSpy = vi.fn(() => Promise.reject(new Error('reached_static_decode')))
    vi.stubGlobal('createImageBitmap', createImageBitmapSpy)

    const vp8xAnimFlags = new Uint8Array(10)
    vp8xAnimFlags[0] = 0x12 // Alpha (0x10) + Animation (0x02)
    const animatedVp8x = buildWebp([['VP8X', vp8xAnimFlags]])
    expect(isAnimatedWebp(animatedVp8x)).toBe(true)
    await expect(squareAvatarPng(new Blob([animatedVp8x], { type: 'image/webp' }))).rejects.toThrow(
      BOT_AVATAR_ANIMATED_WEBP_UNSUPPORTED
    )
    expect(createImageBitmapSpy).not.toHaveBeenCalled()

    const animChunkWebp = buildWebp([
      ['ICCP', new Uint8Array([1, 2, 3])], // Odd-sized chunk exercises RIFF padding
      ['ANIM', new Uint8Array(6)]
    ])
    expect(isAnimatedWebp(animChunkWebp)).toBe(true)
    await expect(
      squareAvatarPng(new Blob([animChunkWebp], { type: 'image/webp' }))
    ).rejects.toThrow(BOT_AVATAR_ANIMATED_WEBP_UNSUPPORTED)
    expect(createImageBitmapSpy).not.toHaveBeenCalled()

    const vp8xStaticFlags = new Uint8Array(10)
    vp8xStaticFlags[0] = 0x30 // ICC (0x20) + Alpha (0x10), no animation bit
    const staticVp8x = buildWebp([
      ['VP8X', vp8xStaticFlags],
      ['VP8L', new Uint8Array(8)]
    ])
    expect(isAnimatedWebp(staticVp8x)).toBe(false)
    await expect(squareAvatarPng(new Blob([staticVp8x], { type: 'image/webp' }))).rejects.toThrow(
      'reached_static_decode'
    )
    expect(createImageBitmapSpy).toHaveBeenCalledTimes(1)
  })
})
