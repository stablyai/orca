// An uploaded picture, cropped square from its center and scaled to Slack's 512 px, as base64 PNG.
import { BOT_AVATAR_SIZE, MAX_BOT_AVATAR_BYTES, isBotAvatarImage } from '#shared/bot-avatar'
import { decodeBase64Bytes } from '#shared/text/base64-bytes'
import { drawSquareBotAvatar, fitBotAvatarPng } from '#shared/bots/avatars/bot-avatar-square'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '#shared/remote-runtime/paired-request-budget'
import { blobToBase64 } from '@/lib/clipboard/images/image-blob-png'
import { convertAnimatedGifToApng } from './animated-bot-avatar'
import { BOT_AVATAR_ANIMATED_TOO_LARGE, isAnimatedPng } from './apng-encoder'
import { pictureTint, rememberPictureTint } from './avatar-picture-tint'

// A paired server closes the connection on a larger request; 1 KB is left for the bot id and revision.
const PAIRED_HOST_AVATAR_MAX_BASE64_CHARS = PAIRED_REQUEST_PARAMS_MAX_BYTES - 1024

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.byteLength; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)))
  }
  return btoa(chunks.join(''))
}

export async function squareAvatarPng(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const animatedGif = convertAnimatedGifToApng(bytes)
  if (animatedGif) {
    const base64 = bytesToBase64(animatedGif.apng)
    rememberPictureTint(base64, pictureTint(animatedGif.firstFrameRgba, BOT_AVATAR_SIZE))
    return base64
  }
  if (isAnimatedPng(bytes)) {
    if (isBotAvatarImage(bytes)) {
      // Decode once through the browser so corrupt image data is rejected and the first frame supplies the tint.
      return withSquareAvatar(file, async (square) => {
        const tint = pictureTint(
          square.getImageData(0, 0, BOT_AVATAR_SIZE, BOT_AVATAR_SIZE).data,
          BOT_AVATAR_SIZE
        )
        const base64 = bytesToBase64(bytes)
        rememberPictureTint(base64, tint)
        return base64
      })
    }
    if (bytes.byteLength > MAX_BOT_AVATAR_BYTES) {
      throw new Error(BOT_AVATAR_ANIMATED_TOO_LARGE)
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

/** `png` as one request to a paired host can carry it: softened when its base64 is over that limit. */
export async function pairedHostAvatarPng(png: string): Promise<string> {
  if (png.length <= PAIRED_HOST_AVATAR_MAX_BASE64_CHARS) {
    return png
  }
  return withSquareAvatar(new Blob([decodeBase64Bytes(png)], { type: 'image/png' }), (square) =>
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
