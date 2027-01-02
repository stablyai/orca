import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOT_AVATAR_SIZE,
  BOT_AVATAR_SOURCE_TYPES,
  MAX_BOT_AVATAR_BYTES,
  isBotAvatarImage
} from '#shared/bot-avatar'
import { decodeBase64Bytes } from '#shared/text/base64-bytes'
import { BOT_AVATAR_ACCEPT, BotAvatarIntakeFailure, avatarPngFromBlob } from './bot-avatar-intake'
import { encodeApng, isAnimatedPng } from '@/lib/bots/avatars/apng-encoder'

function buildTinyGif(width: number, height: number): Uint8Array<ArrayBuffer> {
  const clearCode = 4
  const eoiCode = 5
  const encodeSolid = (pixelCount: number, color: number): number[] => {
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
    emit(clearCode)
    emit(color)
    for (let i = 1; i < pixelCount; i += 1) {
      emit(clearCode)
      emit(color)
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
    return subBlocks
  }

  const out: number[] = [
    0x47,
    0x49,
    0x46,
    0x38,
    0x39,
    0x61,
    width & 0xff,
    (width >> 8) & 0xff,
    height & 0xff,
    (height >> 8) & 0xff,
    0x80,
    0,
    0,
    0,
    0,
    0,
    255,
    0,
    0
  ]
  for (const color of [0, 1]) {
    out.push(0x21, 0xf9, 4, 0, 10, 0, 0, 0)
    out.push(
      0x2c,
      0,
      0,
      0,
      0,
      width & 0xff,
      (width >> 8) & 0xff,
      height & 0xff,
      (height >> 8) & 0xff,
      0,
      2,
      ...encodeSolid(width * height, color)
    )
  }
  out.push(0x3b)
  return new Uint8Array(out)
}

function makeSolidApng(width: number, height: number): Uint8Array<ArrayBuffer> {
  const f0 = new Uint8Array(width * height * 4)
  const f1 = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height * 4; i += 4) {
    f0[i] = 20
    f0[i + 1] = 80
    f0[i + 2] = 200
    f0[i + 3] = 255
    f1[i] = 220
    f1[i + 1] = 40
    f1[i + 2] = 60
    f1[i + 3] = 255
  }
  return new Uint8Array(
    encodeApng({
      width,
      height,
      loopCount: 0,
      frames: [
        { rgba: f0, delayNum: 5 },
        { rgba: f1, delayNum: 5 }
      ],
      maxBytes: MAX_BOT_AVATAR_BYTES
    })
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('avatarPngFromBlob animated intake', () => {
  it('accepts image/apng MIME type, preserves valid 512x512 APNG verbatim and resizes non-512x512 APNGs', async () => {
    expect(BOT_AVATAR_SOURCE_TYPES.has('image/apng')).toBe(true)
    expect(BOT_AVATAR_ACCEPT).toContain('image/apng')

    const apng512 = makeSolidApng(BOT_AVATAR_SIZE, BOT_AVATAR_SIZE)
    const passthrough = await avatarPngFromBlob(new Blob([apng512], { type: 'image/apng' }))
    expect(Array.from(decodeBase64Bytes(passthrough))).toEqual(Array.from(apng512))

    // Non-512x512 APNG (256x256 and 400x300) must be transcoded to 512x512 APNG, never flattened.
    const resized256 = decodeBase64Bytes(
      await avatarPngFromBlob(new Blob([makeSolidApng(256, 256)], { type: 'image/apng' }))
    )
    expect(isBotAvatarImage(resized256)).toBe(true)
    expect(isAnimatedPng(resized256)).toBe(true)

    const resizedRect = decodeBase64Bytes(
      await avatarPngFromBlob(new Blob([makeSolidApng(400, 300)], { type: 'image/png' }))
    )
    expect(isBotAvatarImage(resizedRect)).toBe(true)
    expect(isAnimatedPng(resizedRect)).toBe(true)
  })

  it('maps undersized GIFs, corrupt GIFs, corrupt APNG fdATs, and oversized animated APNGs to intake failures', async () => {
    const smallGif = buildTinyGif(64, 64)
    await expect(avatarPngFromBlob(new Blob([smallGif], { type: 'image/gif' }))).rejects.toEqual(
      new BotAvatarIntakeFailure('too_small')
    )

    const validGif = buildTinyGif(128, 128)
    const truncatedGif = validGif.slice(0, Math.floor(validGif.byteLength / 2))
    await expect(
      avatarPngFromBlob(new Blob([truncatedGif], { type: 'image/gif' }))
    ).rejects.toEqual(new BotAvatarIntakeFailure('type'))

    // Corrupt fdAT on a 512x512 APNG must fail with 'type', never fall back to static canvas.
    const corruptApng = makeSolidApng(BOT_AVATAR_SIZE, BOT_AVATAR_SIZE)
    const view = new DataView(corruptApng.buffer)
    let offset = 8
    while (offset + 12 <= corruptApng.byteLength) {
      const len = view.getUint32(offset)
      const type = String.fromCharCode(
        corruptApng[offset + 4]!,
        corruptApng[offset + 5]!,
        corruptApng[offset + 6]!,
        corruptApng[offset + 7]!
      )
      if (type === 'fdAT') {
        corruptApng[offset + 12] ^= 0xff
        break
      }
      offset += 12 + len
    }
    await expect(avatarPngFromBlob(new Blob([corruptApng], { type: 'image/png' }))).rejects.toEqual(
      new BotAvatarIntakeFailure('type')
    )

    // Exceeding the 256-frame budget on a valid APNG maps cleanly to 'animated_too_big'.
    const manyFrames = Array.from({ length: 257 }, (_, idx) => {
      const rgba = new Uint8Array(128 * 128 * 4)
      rgba[0] = idx & 0xff
      rgba[3] = 255
      return { rgba, delayNum: 5 }
    })
    const tooManyFramesApng = new Uint8Array(
      encodeApng({
        width: 128,
        height: 128,
        loopCount: 0,
        frames: manyFrames,
        maxBytes: MAX_BOT_AVATAR_BYTES
      })
    )
    await expect(
      avatarPngFromBlob(new Blob([tooManyFramesApng], { type: 'image/apng' }))
    ).rejects.toEqual(new BotAvatarIntakeFailure('animated_too_big'))

    // Animated WebP (VP8X animation bit and ANIM chunk) maps to 'animated_webp' without static canvas decode.
    const buildWebp = (fourCc: string, payload: Uint8Array): Uint8Array<ArrayBuffer> => {
      const padded = payload.byteLength + (payload.byteLength & 1)
      const out = new Uint8Array(20 + padded)
      const view = new DataView(out.buffer)
      out.set([0x52, 0x49, 0x46, 0x46], 0)
      view.setUint32(4, 12 + padded, true)
      out.set([0x57, 0x45, 0x42, 0x50], 8)
      for (let i = 0; i < 4; i += 1) {
        out[12 + i] = fourCc.charCodeAt(i)
      }
      view.setUint32(16, payload.byteLength, true)
      out.set(payload, 20)
      return out
    }
    const createImageBitmapSpy = vi.fn(() => Promise.reject(new Error('static_canvas_path')))
    vi.stubGlobal('createImageBitmap', createImageBitmapSpy)

    const animFlags = new Uint8Array(10)
    animFlags[0] = 0x02
    await expect(
      avatarPngFromBlob(new Blob([buildWebp('VP8X', animFlags)], { type: 'image/webp' }))
    ).rejects.toEqual(new BotAvatarIntakeFailure('animated_webp'))
    await expect(
      avatarPngFromBlob(new Blob([buildWebp('ANIM', new Uint8Array(6))], { type: 'image/webp' }))
    ).rejects.toEqual(new BotAvatarIntakeFailure('animated_webp'))
    expect(createImageBitmapSpy).not.toHaveBeenCalled()

    // Static VP8X (Alpha + ICC only, no animation bit) reaches static decode instead of 'animated_webp'.
    const staticFlags = new Uint8Array(10)
    staticFlags[0] = 0x30
    await expect(
      avatarPngFromBlob(new Blob([buildWebp('VP8X', staticFlags)], { type: 'image/webp' }))
    ).rejects.toEqual(new BotAvatarIntakeFailure('type'))
    expect(createImageBitmapSpy).toHaveBeenCalledTimes(1)
  })
})
