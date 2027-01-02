// An uploaded picture, cropped square from its center and scaled to Slack's 512 px, as base64 PNG.
import { BOT_AVATAR_SIZE } from '#shared/bot-avatar'
import { decodeBase64Bytes } from '#shared/text/base64-bytes'
import { drawSquareBotAvatar, fitBotAvatarPng } from '#shared/bots/avatars/bot-avatar-square'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '#shared/remote-runtime/paired-request-budget'
import { blobToBase64 } from '@/lib/clipboard/images/image-blob-png'
import {
  processAnimatedAvatar,
  recompressAnimatedApng,
  type AnimatedAvatarResult
} from './animated-bot-avatar'
import type {
  AnimatedAvatarWorkerRequest,
  AnimatedAvatarWorkerResponse
} from './animated-bot-avatar.worker'
import { hasApngAnimationControl } from './apng-decoder'
import { isAnimatedPng } from './apng-encoder'
import { pictureTint, rememberPictureTint } from './avatar-picture-tint'
import { hasGifSignature } from './gif-decoder'
import { BOT_AVATAR_ANIMATED_WEBP_UNSUPPORTED, isAnimatedWebp } from './webp-probe'

// A paired server closes the connection on a larger request; 1 KB is left for the bot id and revision.
const PAIRED_HOST_AVATAR_MAX_BASE64_CHARS = PAIRED_REQUEST_PARAMS_MAX_BYTES - 1024

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)))
  }
  return btoa(chunks.join(''))
}

async function runAnimatedWorker<T>(
  request: AnimatedAvatarWorkerRequest,
  extract: (response: Extract<AnimatedAvatarWorkerResponse, { ok: true }>) => T,
  fallback: () => T
): Promise<T> {
  if (typeof Worker === 'undefined') {
    return fallback()
  }
  let worker: Worker
  try {
    worker = new Worker(new URL('./animated-bot-avatar.worker.ts', import.meta.url), {
      type: 'module'
    })
  } catch {
    return fallback()
  }
  try {
    return await new Promise<T>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<AnimatedAvatarWorkerResponse>) => {
        if (!data.ok) {
          reject(new Error(data.message))
          return
        }
        resolve(extract(data))
      }
      worker.onerror = (event) => {
        reject(new Error(event.message || 'bot_avatar_invalid'))
      }
      worker.onmessageerror = () => {
        reject(new Error('bot_avatar_invalid'))
      }
      const copy = new Uint8Array(request.bytes)
      const message: AnimatedAvatarWorkerRequest =
        request.kind === 'process'
          ? { kind: 'process', bytes: copy }
          : { kind: 'recompress', bytes: copy, maxBytes: request.maxBytes }
      worker.postMessage(message, [copy.buffer])
    })
  } finally {
    worker.onmessage = null
    worker.onerror = null
    worker.onmessageerror = null
    worker.terminate()
  }
}

async function processAnimatedAvatarAsync(bytes: Uint8Array): Promise<AnimatedAvatarResult | null> {
  return runAnimatedWorker(
    { kind: 'process', bytes },
    (response) => (response.kind === 'process' ? response.result : null),
    () => processAnimatedAvatar(bytes)
  )
}

async function recompressAnimatedApngAsync(
  bytes: Uint8Array,
  maxBytes: number
): Promise<Uint8Array> {
  return runAnimatedWorker(
    { kind: 'recompress', bytes, maxBytes },
    (response) => {
      if (response.kind !== 'recompress') {
        throw new Error('bot_avatar_invalid')
      }
      return response.apng
    },
    () => recompressAnimatedApng(bytes, maxBytes)
  )
}

export async function squareAvatarPng(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (isAnimatedWebp(bytes)) {
    throw new Error(BOT_AVATAR_ANIMATED_WEBP_UNSUPPORTED)
  }
  if (hasGifSignature(bytes) || hasApngAnimationControl(bytes)) {
    const animated = await processAnimatedAvatarAsync(bytes)
    if (animated) {
      const base64 = bytesToBase64(animated.apng)
      rememberPictureTint(base64, pictureTint(animated.firstFrameRgba, BOT_AVATAR_SIZE))
      return base64
    }
  }
  return withSquareAvatar(file, async (square) => {
    // Read once here, where the pixels are at hand, so nothing reads the picture again to tint by it.
    const tint = pictureTint(
      square.getImageData(0, 0, BOT_AVATAR_SIZE, BOT_AVATAR_SIZE).data,
      BOT_AVATAR_SIZE
    )
    const base64 = await pngBase64(square.canvas)
    rememberPictureTint(base64, tint)
    return base64
  })
}

/** `png` as one request to a paired host can carry it: softened (or re-quantized for APNG) when over that limit. */
export async function pairedHostAvatarPng(png: string): Promise<string> {
  if (png.length <= PAIRED_HOST_AVATAR_MAX_BASE64_CHARS) {
    return png
  }
  const bytes = decodeBase64Bytes(png)
  if (hasApngAnimationControl(bytes) || isAnimatedPng(bytes)) {
    const maxRawBytes = Math.floor(PAIRED_HOST_AVATAR_MAX_BASE64_CHARS / 4) * 3
    const recompressed = await recompressAnimatedApngAsync(bytes, maxRawBytes)
    return bytesToBase64(recompressed)
  }
  return withSquareAvatar(new Blob([bytes], { type: 'image/png' }), (square) =>
    fitBotAvatarPng(square.canvas, pngBase64, PAIRED_HOST_AVATAR_MAX_BASE64_CHARS)
  )
}

async function withSquareAvatar<T>(
  file: Blob,
  consume: (square: CanvasRenderingContext2D) => Promise<T>
): Promise<T> {
  const bitmap = await createImageBitmap(file)
  try {
    const context = drawSquareBotAvatar(bitmap, bitmap.width, bitmap.height)
    try {
      return await consume(context)
    } finally {
      context.canvas.width = 0
      context.canvas.height = 0
    }
  } finally {
    bitmap.close()
  }
}

// Async encode and native base64 keep the window responsive.
async function pngBase64(canvas: HTMLCanvasElement): Promise<string> {
  const png = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('bot_avatar_invalid'))),
      'image/png'
    )
  )
  return blobToBase64(png)
}
