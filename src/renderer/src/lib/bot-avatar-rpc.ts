import { uploadAvatar } from '../../../shared/bot-avatar'
import type { Bot } from '../../../shared/bot-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { pairedHostAvatarPng } from '@/lib/bots/avatars/bot-avatar-upload'
import { type BotRef, botTarget, callBotRpc } from './bot-hosts'
import { stampBotHost } from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'

// A paired server closes the connection on a request over its frame limit. Only the desktop's own
// runtime is reached in-process; Orca Web's 'local' host is the server it is paired with.
export function overPairedConnection(ref: BotRef): boolean {
  return botTarget(ref).kind !== 'local' || isWebClientLocation()
}

/** A square 512 px PNG (base64) becomes the bot's picture, kept in its home. */
export async function uploadBotAvatar(ref: BotRef, png: string): Promise<Bot> {
  try {
    const { bot } = await callBotRpc(ref, 'bots.avatar.upload', {
      botId: ref.id,
      png: overPairedConnection(ref) ? await pairedHostAvatarPng(png) : png
    })
    return stampBotHost(ref.hostId, bot)
  } finally {
    // A lost response can follow a committed write.
    await refreshBotHost(ref.hostId)
  }
}

/** What a read without `catalogRevision` gets. */
type AvatarPicture = { png: string | null }

export type AvatarUploadRef = BotRef & { group?: boolean }
export type BotAvatarUploadRead = { png: string | null; verified: boolean }

/** The uploaded picture as base64 PNG, or null when the bot has none. */
export async function readBotAvatarPng(bot: BotRef): Promise<string | null> {
  const { png } = await callBotRpc<'bots.avatar.read', AvatarPicture>(bot, 'bots.avatar.read', {
    botId: bot.id
  })
  return png
}

/** The uploaded picture verified against the host's stored avatar label when available. */
export async function readBotAvatarUpload(
  bot: AvatarUploadRef,
  expectedVersion: string
): Promise<BotAvatarUploadRead> {
  if (bot.group) {
    const { png } = await callBotRpc(bot, 'bots.groups.avatar', {
      groupId: bot.id,
      avatar: uploadAvatar(expectedVersion)
    })
    return { png, verified: true }
  }
  const { png, avatar } = await callBotRpc<'bots.avatar.read', AvatarPicture>(
    bot,
    'bots.avatar.read',
    { botId: bot.id }
  )
  if (avatar !== undefined) {
    if (png !== null && avatar !== uploadAvatar(expectedVersion)) {
      throw new Error('bot_avatar_changed')
    }
    return { png, verified: true }
  }
  return { png, verified: false }
}
