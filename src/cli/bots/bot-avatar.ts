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

/** Orca names an upload by the start of its file's SHA-256, so the bytes show whether they are that
 *  picture: an older host sends no label with them, and a failed upload can leave newer bytes. */
const CONTENT_LABEL = /^upload:([0-9a-f]{16})$/

function avatarImage(png: string, avatar: string | null): BotAvatarImage | null {
  const bytes = Buffer.from(png, 'base64')
  const version = CONTENT_LABEL.exec(avatar ?? '')?.[1]
  if (version && createHash('sha256').update(bytes).digest('hex').slice(0, 16) !== version) {
    return null
  }
  const type = detectImageFileSignature(bytes)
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
    const label = isUploadAvatar(bot.avatar) ? bot.avatar : null
    // An older host sends no label; a picture where the list had none still shows that it changed.
    const sameLabel = readLabel === undefined ? label !== null || png === null : readLabel === label
    if (sameLabel && label && png === null) {
      // Not "no image": a script would cache that under a revision that stays the same.
      throw new RuntimeClientError(
        'bot_avatar_unavailable',
        `${bot.name} has an uploaded picture, but its host could not read the file. Try again later.`
      )
    }
    const image = sameLabel && label && png ? avatarImage(png, label) : null
    if (!sameLabel || (label && !image)) {
      throw new RuntimeClientError(
        'bot_avatar_changed',
        `${bot.name}'s picture is not the one its host lists: it changed during the read, or an upload failed. Run the command again.`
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
      // Not the host's write counter: that one is absent on older hosts. With the image itself, since a
      // label from before content hashes can stay the same over new bytes.
      revision: createHash('sha256')
        .update(JSON.stringify(image ? [...look, image.base64] : look))
        .digest('hex')
        .slice(0, 16),
      image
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
