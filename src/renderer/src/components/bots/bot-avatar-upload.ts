// An uploaded picture, cropped square from its center and scaled to Slack's 512 px, as base64 PNG.
import { BOT_AVATAR_SIZE } from '../../../../shared/bot-avatar'
import { drawSquareBotAvatar, fitBotAvatarPng } from '../../../../shared/bots/bot-avatar-square'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../../../shared/remote-runtime/paired-request-budget'
import { decodeBase64Bytes } from '@/lib/base64-bytes'
import { blobToBase64 } from '@/lib/clipboard/images/image-blob-png'
import { pictureTint, rememberPictureTint } from './avatar-picture-tint'

// A paired server closes the connection on a larger request; 1 KB is left for the bot id and revision.
const PAIRED_HOST_AVATAR_MAX_BASE64_CHARS = PAIRED_REQUEST_PARAMS_MAX_BYTES - 1024

export function squareAvatarPng(file: Blob): Promise<string> {
  return withSquareAvatar(file, async (square) => {
    // Read once here, where the pixels are at hand, so nothing reads the picture again to tint by it.
    const tint = squareTint(square)
    const base64 = await pngBase64(square.canvas)
    rememberPictureTint(base64, tint)
    return base64
  })
}

/** `png` itself (base64) as the bot's picture: it already fits, so only its tint is read. Drawing it would
 *  keep one frame of an animation, but a picture the window cannot decode is still refused. */
export function unchangedAvatarPng(file: Blob, png: string): Promise<string> {
  return withSquareAvatar(file, async (square) => {
    rememberPictureTint(png, squareTint(square))
    return png
  })
}

function squareTint(square: CanvasRenderingContext2D): string | null {
  return pictureTint(
    square.getImageData(0, 0, BOT_AVATAR_SIZE, BOT_AVATAR_SIZE).data,
    BOT_AVATAR_SIZE
  )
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
