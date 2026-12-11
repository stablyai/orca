// Converts an agent's existing picture (uploaded PNG or mascot) to a bounded JPEG for new one-tap Telegram pairing.
import { encodeBase64Bytes } from '@/lib/base64-bytes'
import { readBotAvatarPng } from '@/lib/bot-avatar-rpc'
import { BOT_AVATAR_SIZE, parseBotAvatar } from '../../../../../shared/bot-avatar'
import type { Bot } from '../../../../../shared/bot-types'
import { wornBotOutfit } from '../../../../../shared/bots/bot-avatar-outfit'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { TELEGRAM_INITIAL_PHOTO_MAX_BYTES } from '../../../../../shared/rpc-contract/bots-connector-setup-params'
import { drawBotSlackIcon } from '../bot-slack-icon-raster'

const PHOTO_PREP_TIMEOUT_MS = 2_000
const JPEG_QUALITIES = [0.85, 0.72, 0.58] as const

/** Draws a PNG data URL onto a white-filled 512 px canvas and encodes a bounded base64 JPEG. */
export async function pngDataUrlToBoundedJpegBase64(
  dataUrl: string,
  maxBytes = TELEGRAM_INITIAL_PHOTO_MAX_BYTES
): Promise<string | undefined> {
  const image = new Image()
  image.src = dataUrl
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = BOT_AVATAR_SIZE
  canvas.height = BOT_AVATAR_SIZE
  try {
    const context = canvas.getContext('2d')
    if (!context) {
      return undefined
    }
    // JPEG has no alpha: flatten transparent pixels onto white, matching agent-image-convert.worker.ts.
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, BOT_AVATAR_SIZE, BOT_AVATAR_SIZE)
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, BOT_AVATAR_SIZE, BOT_AVATAR_SIZE)
    for (const quality of JPEG_QUALITIES) {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality))
      if (blob && blob.size > 0 && blob.size <= maxBytes) {
        return encodeBase64Bytes(new Uint8Array(await blob.arrayBuffer()))
      }
    }
    return undefined
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

/** Returns a bounded base64 `.JPG` for new one-tap Telegram creation, or undefined on none/timeout/failure. */
export async function prepareTelegramPairingPhotoJpeg(bot: Bot): Promise<string | undefined> {
  const parsed = bot.shareViewer ? null : parseBotAvatar(bot.avatar)
  if (parsed?.kind !== 'upload' && parsed?.kind !== 'mascot') {
    return undefined
  }
  const outfit = parsed.kind === 'mascot' ? wornBotOutfit(bot.avatarOutfit) : null
  if (parsed.kind === 'mascot' && bot.avatarOutfit && outfit === null) {
    return undefined
  }
  try {
    return await withTimeout(
      (async () => {
        const png =
          parsed.kind === 'upload'
            ? await readBotAvatarPng(bot)
            : await drawBotSlackIcon(parsed.id, bot.avatarColor ?? null, outfit)
        return png ? await pngDataUrlToBoundedJpegBase64(`data:image/png;base64,${png}`) : undefined
      })(),
      PHOTO_PREP_TIMEOUT_MS,
      undefined
    )
  } catch (error) {
    console.warn('[telegram-setup] could not prepare profile photo for pairing', error)
    return undefined
  }
}
