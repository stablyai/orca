import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { resolve } from 'node:path'
import { BOT_AVATAR_SIZE, MAX_BOT_AVATAR_SIZE } from '#shared/bot-avatar'
import { BOTS_AVATAR_REVISION_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { Bot } from '#shared/bot-types'
import {
  NodeFileNotRegularError,
  NodeFileReadTooLargeError,
  readNodeFileWithinLimit
} from '#shared/file-content/node-bounded-file-reader'
import { readPngDimensions } from '#shared/file-preview/raster-image-dimensions'
import { pairedRequestFileBudget } from '#shared/remote-runtime/paired-request-budget'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot-client'

// One request carries the picture as base64, and a paired host refuses a larger one. The host's own
// 2 MB cap is reached only by Orca's settings, which re-encode on a canvas the CLI does not have.
export const BOT_AVATAR_CLI_MAX_BYTES = pairedRequestFileBudget(1024)

function kilobytes(bytes: number): string {
  return `${Math.floor(bytes / 1024)} KB`
}

const PICTURE_RULE = `a square PNG, ${BOT_AVATAR_SIZE} to ${MAX_BOT_AVATAR_SIZE} px a side and at most ${kilobytes(BOT_AVATAR_CLI_MAX_BYTES)}`

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

function tooBig(bytes: number): RuntimeClientError {
  return invalid(
    `The picture is ${kilobytes(bytes)}; the CLI can send at most ${kilobytes(BOT_AVATAR_CLI_MAX_BYTES)}. Scale it to ${BOT_AVATAR_SIZE} px, the size Orca shows (on a Mac: sips -Z ${BOT_AVATAR_SIZE} in.png --out out.png), or set it in Orca's bot settings, which shrink any picture.`
  )
}

/** Verifies PNG chunk framing (IHDR, at least one non-empty IDAT, and IEND) so truncated headers are rejected. */
function hasValidPngChunks(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 33) {
    return false
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  let sawIhdr = false
  let sawIdat = false
  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false)
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!
    )
    const next = offset + 12 + length
    if (next > bytes.byteLength) {
      return false
    }
    if (!sawIhdr) {
      if (type !== 'IHDR' || length !== 13) {
        return false
      }
      sawIhdr = true
    } else if (type === 'IDAT' && length > 0) {
      sawIdat = true
    } else if (type === 'IEND') {
      return length === 0 && sawIdat
    }
    offset = next
  }
  return false
}

/** The file's bytes as the base64 PNG bots.avatar.upload takes, or why the host would refuse it. */
export function botAvatarUploadPng(bytes: Uint8Array): string {
  if (bytes.byteLength > BOT_AVATAR_CLI_MAX_BYTES) {
    throw tooBig(bytes.byteLength)
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    // The host stores PNG only, and cropping and re-encoding need a canvas the CLI does not have.
    throw invalid(
      `That is a JPEG; a bot picture must be ${PICTURE_RULE}. Convert it first (on a Mac: sips -s format png in.jpg --out out.png), or set it in Orca's bot settings, which crop and convert any picture.`
    )
  }
  const size = readPngDimensions(bytes)
  if (!size || !hasValidPngChunks(bytes)) {
    throw invalid(`That is not a valid PNG; a bot picture must be ${PICTURE_RULE}.`)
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
): RpcSendParams<'bots.avatar.upload'> {
  return {
    botId: bot.id,
    png,
    expectedAvatarRevision: bot.avatarRevision ?? 0,
    ...(bot.avatarRevisionEpoch ? { expectedAvatarEpoch: bot.avatarRevisionEpoch } : {})
  }
}

export async function readBotAvatarFile(path: string): Promise<Uint8Array> {
  const absolute = resolve(path)
  try {
    const { buffer } = await readNodeFileWithinLimit(absolute, BOT_AVATAR_CLI_MAX_BYTES, {
      regularFileOnly: true
    })
    return buffer
  } catch (error) {
    if (error instanceof NodeFileReadTooLargeError) {
      throw tooBig(error.observedBytes)
    }
    if (error instanceof NodeFileNotRegularError) {
      throw invalid(`${absolute} is not a regular file.`)
    }
    throw invalid(`Can't read ${absolute}`)
  }
}

export async function assertBotAvatarUploadSupported(client: HandlerContext['client']) {
  const status = await client.call<RpcResultByMethod['status.get']>('status.get')
  if (!status.result.capabilities?.includes(BOTS_AVATAR_REVISION_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'The host running this bot is on an older Orca build that does not support revision-guarded bot picture uploads yet. Update Orca on that host and try again.'
    )
  }
}

/** Uploads the picture, refused with a clear message if the bot's picture changed since `bot` was read. */
export async function uploadBotAvatarPng(
  client: HandlerContext['client'],
  bot: Pick<Bot, 'id' | 'name' | 'avatarRevision' | 'avatarRevisionEpoch'>,
  png: string
) {
  try {
    return await callBots(client, 'bots.avatar.upload', botAvatarUploadParams(bot, png))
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
