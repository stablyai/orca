import {
  type BotAvatarVariants,
  BOT_AVATAR_VARIANTS_PREFIX,
  uploadAvatar
} from '../../../shared/bot-avatar'
import { BOTS_AVATAR_VARIANTS_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '#shared/remote-runtime/paired-request-budget'
import { readBotHostStatus } from './bot-host-status'
import type { Bot } from '../../../shared/bot-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { pairedHostAvatarPng } from '@/lib/bots/avatars/bot-avatar-upload'
import { type BotRef, botTarget, callBotRpc } from './bot-hosts'
import { stampBotHost } from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'

// A paired server closes the connection on a request over its frame limit. Only the desktop's own
// runtime is reached in-process; Orca Web's 'local' host is the server it is paired with.
function overPairedConnection(ref: BotRef): boolean {
  return botTarget(ref).kind !== 'local' || isWebClientLocation()
}

/** A square 512 px PNG (base64) becomes the bot's picture, kept in its home, with any animations. */
export async function uploadBotAvatar(
  ref: BotRef,
  png: string,
  variants?: BotAvatarVariants
): Promise<Bot> {
  try {
    const paired = overPairedConnection(ref)
    const params = {
      botId: ref.id,
      png: paired ? await pairedHostAvatarPng(png) : png,
      ...(variants && { variants })
    }
    if (variants && paired) {
      if (
        new TextEncoder().encode(JSON.stringify(params)).length > PAIRED_REQUEST_PARAMS_MAX_BYTES
      ) {
        throw new Error('bot_avatar_paired_limit')
      }
      const host = await readBotHostStatus(ref.hostId)
      if (!host?.capabilities?.includes(BOTS_AVATAR_VARIANTS_RUNTIME_CAPABILITY)) {
        throw new Error('bot_avatar_old_host')
      }
    }
    const { bot } = await callBotRpc<{ bot: Bot }>(ref, 'bots.avatar.upload', params)
    return stampBotHost(ref.hostId, bot)
  } finally {
    // A lost response can follow a committed write.
    await refreshBotHost(ref.hostId)
  }
}

export type BotAvatarUploadRead = {
  png: string | null
  variants?: BotAvatarVariants
  verified: boolean
}

export function readBotAvatarPictures(
  bot: BotRef
): Promise<{ png: string | null; variants?: BotAvatarVariants }> {
  return callBotRpc(bot, 'bots.avatar.read', { botId: bot.id, withVariants: true })
}

/** The uploaded picture as base64 PNG, or null when the bot has none. */
export async function readBotAvatarPng(bot: BotRef): Promise<string | null> {
  const { png } = await callBotRpc<{ png: string | null }>(bot, 'bots.avatar.read', {
    botId: bot.id
  })
  return png
}

/** The uploaded picture verified against the host's stored avatar label when available. */
export async function readBotAvatarUpload(
  bot: BotRef,
  expectedVersion: string
): Promise<BotAvatarUploadRead> {
  const { png, avatar, variants } = await callBotRpc<{
    png: string | null
    avatar?: string | null
    variants?: BotAvatarVariants
  }>(bot, 'bots.avatar.read', {
    botId: bot.id,
    ...(expectedVersion.startsWith(BOT_AVATAR_VARIANTS_PREFIX) && { withVariants: true })
  })
  if (avatar !== undefined) {
    if (png !== null && avatar !== uploadAvatar(expectedVersion)) {
      throw new Error('bot_avatar_changed')
    }
    return { png, variants, verified: true }
  }
  return { png, variants, verified: false }
}
