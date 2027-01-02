// Transcodes an animated GIF into a center-cropped square 512 px APNG for bot avatars.
import {
  BOT_AVATAR_SIZE,
  MAX_BOT_AVATAR_BYTES,
  MIN_BOT_AVATAR_SOURCE_SIDE,
  isBotAvatarImage
} from '#shared/bot-avatar'
import { BOT_AVATAR_TOO_SMALL } from '#shared/bots/avatars/bot-avatar-square'
import { encodeApng } from './apng-encoder'
import { decodeGifFrames, hasGifSignature } from './gif-decoder'

type AnimatedGifAvatar = {
  apng: Uint8Array
  firstFrameRgba: Uint8ClampedArray
}

function cropAndScaleNearest(
  src: Uint8Array,
  srcWidth: number,
  cropX: number,
  cropY: number,
  side: number,
  targetSize: number
): Uint8Array {
  const out = new Uint8Array(targetSize * targetSize * 4)
  for (let dy = 0; dy < targetSize; dy += 1) {
    const sy = cropY + Math.floor((dy * side) / targetSize)
    for (let dx = 0; dx < targetSize; dx += 1) {
      const sx = cropX + Math.floor((dx * side) / targetSize)
      const si = (sy * srcWidth + sx) * 4
      const di = (dy * targetSize + dx) * 4
      out[di] = src[si]!
      out[di + 1] = src[si + 1]!
      out[di + 2] = src[si + 2]!
      out[di + 3] = src[si + 3]!
    }
  }
  return out
}

function cropAndScaleBilinear(
  src: Uint8Array,
  srcWidth: number,
  cropX: number,
  cropY: number,
  side: number,
  targetSize: number
): Uint8Array {
  const out = new Uint8Array(targetSize * targetSize * 4)
  const scale = side / targetSize
  const maxLocal = side - 1

  for (let dy = 0; dy < targetSize; dy += 1) {
    const fy = (dy + 0.5) * scale - 0.5
    const y0 = Math.max(0, Math.min(maxLocal, Math.floor(fy)))
    const y1 = Math.min(maxLocal, y0 + 1)
    const wy = Math.max(0, Math.min(1, fy - y0))
    const row0 = (cropY + y0) * srcWidth
    const row1 = (cropY + y1) * srcWidth

    for (let dx = 0; dx < targetSize; dx += 1) {
      const fx = (dx + 0.5) * scale - 0.5
      const x0 = Math.max(0, Math.min(maxLocal, Math.floor(fx)))
      const x1 = Math.min(maxLocal, x0 + 1)
      const wx = Math.max(0, Math.min(1, fx - x0))

      const i00 = (row0 + cropX + x0) * 4
      const i10 = (row0 + cropX + x1) * 4
      const i01 = (row1 + cropX + x0) * 4
      const i11 = (row1 + cropX + x1) * 4

      const w00 = (1 - wx) * (1 - wy)
      const w10 = wx * (1 - wy)
      const w01 = (1 - wx) * wy
      const w11 = wx * wy

      const a00 = src[i00 + 3]!
      const a10 = src[i10 + 3]!
      const a01 = src[i01 + 3]!
      const a11 = src[i11 + 3]!

      // Premultiply RGB by alpha so transparent neighbors never bleed dark halos onto edges.
      const a = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11
      const di = (dy * targetSize + dx) * 4
      if (a <= 0.5) {
        continue
      }
      const r =
        (w00 * src[i00]! * a00 +
          w10 * src[i10]! * a10 +
          w01 * src[i01]! * a01 +
          w11 * src[i11]! * a11) /
        a
      const g =
        (w00 * src[i00 + 1]! * a00 +
          w10 * src[i10 + 1]! * a10 +
          w01 * src[i01 + 1]! * a01 +
          w11 * src[i11 + 1]! * a11) /
        a
      const b =
        (w00 * src[i00 + 2]! * a00 +
          w10 * src[i10 + 2]! * a10 +
          w01 * src[i01 + 2]! * a01 +
          w11 * src[i11 + 2]! * a11) /
        a
      out[di] = Math.round(r)
      out[di + 1] = Math.round(g)
      out[di + 2] = Math.round(b)
      out[di + 3] = Math.round(a)
    }
  }
  return out
}

/**
 * Converts a multi-frame GIF into a square 512 px APNG.
 * Returns null for non-GIF bytes or single-frame GIFs so callers keep the static canvas path.
 * Throws on corrupt GIFs, undersized GIFs (< 128 px), or outputs exceeding MAX_BOT_AVATAR_BYTES.
 */
export function convertAnimatedGifToApng(bytes: Uint8Array): AnimatedGifAvatar | null {
  if (!hasGifSignature(bytes)) {
    return null
  }
  const gif = decodeGifFrames(bytes)
  if (gif.frames.length < 2) {
    return null
  }

  const side = Math.min(gif.width, gif.height)
  if (side < MIN_BOT_AVATAR_SOURCE_SIDE) {
    throw new Error(BOT_AVATAR_TOO_SMALL)
  }

  const cropX = Math.floor((gif.width - side) / 2)
  const cropY = Math.floor((gif.height - side) / 2)
  // Exact integer upscales (e.g. 256 -> 512) keep crisp edges and pack far smaller than smoothed upscales.
  const useNearest = side <= BOT_AVATAR_SIZE && BOT_AVATAR_SIZE % side === 0
  const scaledFrames = gif.frames.map((frame) => ({
    rgba: useNearest
      ? cropAndScaleNearest(frame.rgba, gif.width, cropX, cropY, side, BOT_AVATAR_SIZE)
      : cropAndScaleBilinear(frame.rgba, gif.width, cropX, cropY, side, BOT_AVATAR_SIZE),
    delayCs: frame.delayCs
  }))

  const apng = encodeApng({
    width: BOT_AVATAR_SIZE,
    height: BOT_AVATAR_SIZE,
    loopCount: gif.loopCount,
    frames: scaledFrames,
    maxBytes: MAX_BOT_AVATAR_BYTES
  })
  if (!isBotAvatarImage(apng)) {
    throw new Error('bot_avatar_invalid')
  }

  const first = scaledFrames[0]!.rgba
  return {
    apng,
    firstFrameRgba: new Uint8ClampedArray(first.buffer, first.byteOffset, first.byteLength)
  }
}
