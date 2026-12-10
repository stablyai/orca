import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { BOT_AVATAR_SIZE, MAX_BOT_AVATAR_BYTES, MAX_BOT_AVATAR_SIZE } from '../../shared/bot-avatar'
import type { Bot } from '../../shared/bot-types'
import { readPngDimensions } from '../../shared/file-preview/raster-image-dimensions'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot'

const PICTURE_RULE = `a square PNG, ${BOT_AVATAR_SIZE} to ${MAX_BOT_AVATAR_SIZE} px a side and at most ${MAX_BOT_AVATAR_BYTES / 1024 / 1024} MB`

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function tooBig(bytes: number): RuntimeClientError {
  return invalid(`The picture is ${megabytes(bytes)}; a bot picture must be ${PICTURE_RULE}.`)
}

/** The file's bytes as the base64 PNG bots.avatar.upload takes, or why the host would refuse it. */
export function botAvatarUploadPng(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_BOT_AVATAR_BYTES) {
    throw tooBig(bytes.byteLength)
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    // The host stores PNG only, and cropping and re-encoding need a canvas the CLI does not have.
    throw invalid(
      `That is a JPEG; a bot picture must be ${PICTURE_RULE}. Convert it first (on a Mac: sips -s format png in.jpg --out out.png), or set it in Orca's bot settings, which crop and convert any picture.`
    )
  }
  const size = readPngDimensions(bytes)
  if (!size) {
    throw invalid(`That is not a PNG or JPEG; a bot picture must be ${PICTURE_RULE}.`)
  }
  if (
    size.width !== size.height ||
    size.width < BOT_AVATAR_SIZE ||
    size.width > MAX_BOT_AVATAR_SIZE
  ) {
    throw invalid(
      `The picture is ${size.width}x${size.height} px; a bot picture must be ${PICTURE_RULE}. Orca's bot settings crop and scale any picture.`
    )
  }
  return Buffer.from(bytes).toString('base64')
}

/** The picture write is refused if anything changed the bot's picture since it was read. */
export function botAvatarUploadParams(
  bot: Pick<Bot, 'id' | 'avatarRevision' | 'avatarRevisionEpoch'>,
  png: string
): Record<string, unknown> {
  return {
    botId: bot.id,
    png,
    expectedAvatarRevision: bot.avatarRevision ?? 0,
    ...(bot.avatarRevisionEpoch ? { expectedAvatarEpoch: bot.avatarRevisionEpoch } : {})
  }
}

export async function readBotAvatarFile(path: string): Promise<Uint8Array> {
  const absolute = resolve(path)
  let size: number
  try {
    size = (await stat(absolute)).size
  } catch {
    throw invalid(`Can't read ${absolute}`)
  }
  // Checked before reading, so a huge file is never loaded.
  if (size > MAX_BOT_AVATAR_BYTES) {
    throw tooBig(size)
  }
  return new Uint8Array(await readFile(absolute))
}

/** Uploads the picture, refused with a clear message if the bot's picture changed since `bot` was read. */
export async function uploadBotAvatarPng(
  client: HandlerContext['client'],
  bot: Pick<Bot, 'id' | 'name' | 'avatarRevision' | 'avatarRevisionEpoch'>,
  png: string
) {
  try {
    return await callBots<{ bot: Bot }>(
      client,
      'bots.avatar.upload',
      botAvatarUploadParams(bot, png)
    )
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'bot_avatar_changed') {
      throw new RuntimeClientError(
        'bot_avatar_changed',
        `${bot.name}'s picture changed while this ran, so it was left as it is. Run the command again to replace it.`
      )
    }
    if (error instanceof RuntimeClientError && error.code === 'bot_avatar_invalid') {
      throw new RuntimeClientError(
        'bot_avatar_invalid',
        `The host refused the picture; a bot picture must be ${PICTURE_RULE}.`
      )
    }
    throw error
  }
}
