import { createHash } from 'node:crypto'
import { isUploadAvatar, parseBotAvatar } from '../../shared/bot-avatar'
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { formatBase64PayloadByteCount } from '../screenshots/base64-payload-byte-count'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

type BotAvatarImage = { mimeType: string; base64: string }

function avatarImage(png: string): BotAvatarImage {
  const type = detectImageFileSignature(Buffer.from(png, 'base64'))
  if (!type) {
    throw new RuntimeClientError('bot_avatar_invalid', "The bot's picture is not an image")
  }
  return { mimeType: type.mimeType, base64: png }
}

export const BOT_AVATAR_HANDLERS: Record<string, CommandHandler> = {
  'bot avatar': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const read = await callBots<{ png: string | null; avatar?: string | null }>(
      client,
      'bots.avatar.read',
      { botId: bot.id }
    )
    const { png, avatar: readLabel } = read.result
    // Older hosts send no label to check the bytes against.
    if (readLabel !== undefined && readLabel !== (isUploadAvatar(bot.avatar) ? bot.avatar : null)) {
      throw new RuntimeClientError(
        'bot_avatar_changed',
        `${bot.name}'s picture changed while it was being read. Run the command again.`
      )
    }
    const look = [bot.avatar, bot.avatarColor ?? null, bot.avatarOutfit ?? null] as const
    const [avatar, avatarColor, avatarOutfit] = look
    const result = {
      botId: bot.id,
      kind: parseBotAvatar(avatar)?.kind ?? 'none',
      avatar,
      avatarColor,
      avatarOutfit,
      // Not the host's write counter: that one is absent on older hosts.
      revision: createHash('sha256').update(JSON.stringify(look)).digest('hex').slice(0, 16),
      image: png === null ? null : avatarImage(png)
    }
    printResult({ ...read, result }, json, ({ kind, image }) =>
      [
        `${bot.name}: ${avatar ?? 'no avatar'} (${kind})`,
        image
          ? `${image.mimeType}, ${formatBase64PayloadByteCount(image.base64)}. Use --json for the image.`
          : 'No image.'
      ].join('\n')
    )
  }
}
