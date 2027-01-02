// Transcodes animated GIFs and APNGs into center-cropped square 512 px APNGs for bot avatars.
import {
  BOT_AVATAR_SIZE,
  MAX_BOT_AVATAR_BYTES,
  MIN_BOT_AVATAR_SOURCE_SIDE,
  isBotAvatarImage
} from '#shared/bot-avatar'
import { BOT_AVATAR_TOO_SMALL } from '#shared/bots/avatars/bot-avatar-square'
import { decodeApngFrames, hasApngAnimationControl } from './apng-decoder'
import { BOT_AVATAR_ANIMATED_TOO_LARGE, encodeApng } from './apng-encoder'
import type { ApngFrameInput } from './apng-palette'
import { MAX_GIF_FRAMES, decodeGifFrames, hasGifSignature, probeGifFrameCount } from './gif-decoder'

const MAX_ANIMATED_AVATAR_FRAMES = MAX_GIF_FRAMES
const MAX_APNG_PASSTHROUGH_FRAMES = 1024
const SCALED_FRAME_BYTES = BOT_AVATAR_SIZE * BOT_AVATAR_SIZE * 4
const MAX_SCALED_FRAME_BYTES = 256 * 1024 * 1024
const COMPACT_PALETTE_SIZES = [128, 64, 32] as const

export type AnimatedAvatarResult = {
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

function scaleCenterSquare(rgba: Uint8Array, width: number, height: number): Uint8Array {
  if (width === BOT_AVATAR_SIZE && height === BOT_AVATAR_SIZE) {
    return rgba.slice()
  }
  const side = Math.min(width, height)
  const cropX = Math.floor((width - side) / 2)
  const cropY = Math.floor((height - side) / 2)
  // Exact integer upscales (e.g. 256 -> 512) keep crisp edges and pack far smaller than smoothed upscales.
  return side <= BOT_AVATAR_SIZE && BOT_AVATAR_SIZE % side === 0
    ? cropAndScaleNearest(rgba, width, cropX, cropY, side, BOT_AVATAR_SIZE)
    : cropAndScaleBilinear(rgba, width, cropX, cropY, side, BOT_AVATAR_SIZE)
}

/**
 * Converts a multi-frame GIF into a square 512 px APNG.
 * Returns null for non-GIF bytes or single-frame GIFs so callers keep the static canvas path.
 * Throws on corrupt GIFs, undersized GIFs (< 128 px), or outputs exceeding limits.
 */
export function convertAnimatedGifToApng(bytes: Uint8Array): AnimatedAvatarResult | null {
  if (!hasGifSignature(bytes)) {
    return null
  }
  if (probeGifFrameCount(bytes) < 2) {
    return null
  }

  let gifWidth = 0
  let gifHeight = 0
  let scaledBytes = 0
  const scaledFrames: ApngFrameInput[] = []

  const gif = decodeGifFrames(bytes, {
    maxFrames: MAX_ANIMATED_AVATAR_FRAMES,
    onHeader: ({ width, height }) => {
      if (Math.min(width, height) < MIN_BOT_AVATAR_SOURCE_SIDE) {
        throw new Error(BOT_AVATAR_TOO_SMALL)
      }
      gifWidth = width
      gifHeight = height
    },
    onFrame: (rgba, delayCs) => {
      scaledBytes += SCALED_FRAME_BYTES
      if (scaledBytes > MAX_SCALED_FRAME_BYTES) {
        throw new Error(BOT_AVATAR_ANIMATED_TOO_LARGE)
      }
      scaledFrames.push({
        rgba: scaleCenterSquare(rgba, gifWidth, gifHeight),
        delayNum: Math.min(0xffff, Math.max(1, delayCs)),
        delayDen: 100
      })
    }
  })

  if (scaledFrames.length < 2) {
    return null
  }

  // GIF NETSCAPE2.0 positive N means N repeats after the first play (N + 1 total plays); 0 = infinite.
  const numPlays = gif.loopCount === null ? 1 : gif.loopCount === 0 ? 0 : gif.loopCount + 1
  const apng = encodeApng({
    width: BOT_AVATAR_SIZE,
    height: BOT_AVATAR_SIZE,
    loopCount: numPlays,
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

/**
 * Validates and (when dimensions or byte size do not qualify) resizes/re-encodes a multi-frame APNG.
 * Returns null for non-APNG inputs. Never allows a multi-frame APNG to fall through to static flattening.
 */
export function convertAnimatedPngToApng(bytes: Uint8Array): AnimatedAvatarResult | null {
  if (!hasApngAnimationControl(bytes)) {
    return null
  }

  if (isBotAvatarImage(bytes)) {
    const firstFrames: Uint8Array[] = []
    let width = 0
    let height = 0
    decodeApngFrames(bytes, {
      maxFrames: MAX_APNG_PASSTHROUGH_FRAMES,
      onHeader: (header) => {
        width = header.width
        height = header.height
      },
      onFrame: (rgba, _delayNum, _delayDen, frameIndex) => {
        if (frameIndex === 0) {
          firstFrames.push(scaleCenterSquare(rgba, width, height))
        }
      }
    })
    const first = firstFrames[0]
    if (!first) {
      throw new Error('bot_avatar_invalid')
    }
    return {
      apng: bytes,
      firstFrameRgba: new Uint8ClampedArray(first.buffer, first.byteOffset, first.byteLength)
    }
  }

  let srcWidth = 0
  let srcHeight = 0
  let scaledBytes = 0
  const scaledFrames: ApngFrameInput[] = []
  const header = decodeApngFrames(bytes, {
    maxFrames: MAX_ANIMATED_AVATAR_FRAMES,
    onHeader: ({ width, height }) => {
      if (Math.min(width, height) < MIN_BOT_AVATAR_SOURCE_SIDE) {
        throw new Error(BOT_AVATAR_TOO_SMALL)
      }
      srcWidth = width
      srcHeight = height
    },
    onFrame: (rgba, delayNum, delayDen) => {
      scaledBytes += SCALED_FRAME_BYTES
      if (scaledBytes > MAX_SCALED_FRAME_BYTES) {
        throw new Error(BOT_AVATAR_ANIMATED_TOO_LARGE)
      }
      scaledFrames.push({
        rgba: scaleCenterSquare(rgba, srcWidth, srcHeight),
        delayNum,
        delayDen
      })
    }
  })

  const apng = encodeApng({
    width: BOT_AVATAR_SIZE,
    height: BOT_AVATAR_SIZE,
    loopCount: header.numPlays,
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

/** Processes either an animated GIF or an animated PNG; returns null for static images. */
export function processAnimatedAvatar(bytes: Uint8Array): AnimatedAvatarResult | null {
  return convertAnimatedGifToApng(bytes) ?? convertAnimatedPngToApng(bytes)
}

/** Re-encodes an animated APNG with progressively tighter palettes to fit `maxBytes` (e.g. paired hosts). */
export function recompressAnimatedApng(bytes: Uint8Array, maxBytes: number): Uint8Array {
  let srcWidth = 0
  let srcHeight = 0
  let scaledBytes = 0
  const scaledFrames: ApngFrameInput[] = []

  const header = decodeApngFrames(bytes, {
    maxFrames: MAX_ANIMATED_AVATAR_FRAMES,
    onHeader: ({ width, height }) => {
      if (Math.min(width, height) < MIN_BOT_AVATAR_SOURCE_SIDE) {
        throw new Error(BOT_AVATAR_TOO_SMALL)
      }
      srcWidth = width
      srcHeight = height
    },
    onFrame: (rgba, delayNum, delayDen) => {
      scaledBytes += SCALED_FRAME_BYTES
      if (scaledBytes > MAX_SCALED_FRAME_BYTES) {
        throw new Error(BOT_AVATAR_ANIMATED_TOO_LARGE)
      }
      scaledFrames.push({
        rgba: scaleCenterSquare(rgba, srcWidth, srcHeight),
        delayNum,
        delayDen
      })
    }
  })

  return encodeApng({
    width: BOT_AVATAR_SIZE,
    height: BOT_AVATAR_SIZE,
    loopCount: header.numPlays,
    frames: scaledFrames,
    maxBytes,
    preferCompact: true,
    paletteSizes: COMPACT_PALETTE_SIZES
  })
}
