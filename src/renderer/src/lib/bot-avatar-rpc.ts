import { type BotPictureRevision, uploadAvatar } from '../../../shared/bot-avatar'
import type { Bot } from '../../../shared/bot-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { pairedHostAvatarPng } from '@/components/bots/bot-avatar-upload'
import { type BotRef, botTarget, callBotRpc } from './bot-hosts'
import { stampBotHost } from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'

// A paired server closes the connection on a request over its frame limit. Only the desktop's own
// runtime is reached in-process; Topo Web's 'local' host is the server it is paired with.
function overPairedConnection(ref: BotRef): boolean {
  return botTarget(ref).kind !== 'local' || isWebClientLocation()
}

/** A square 512 px PNG (base64) becomes the bot's picture, kept in its home. With `revision`, refused
 *  (bot_avatar_changed) if another picture, color or outfit write landed since; send it only to a host
 *  with bots.avatar-revision.v3. */
export async function uploadBotAvatar(
  ref: BotRef,
  png: string,
  expected?: BotPictureRevision
): Promise<Bot> {
  try {
    const { bot } = await callBotRpc<{ bot: Bot }>(ref, 'bots.avatar.upload', {
      botId: ref.id,
      png: overPairedConnection(ref) ? await pairedHostAvatarPng(png) : png,
      expectedAvatarRevision: expected?.revision,
      expectedAvatarEpoch: expected?.epoch
    })
    return stampBotHost(ref.hostId, bot)
  } finally {
    // A lost response can follow a committed write. The next Generate needs the host's revision.
    await refreshBotHost(ref.hostId)
  }
}

export async function readBotGenerationRevision(
  ref: BotRef,
  catalogRevision: number,
  catalogEpoch?: string
): Promise<BotPictureRevision> {
  const token = await callBotRpc<BotPictureRevision>(ref, 'bots.avatar.read', {
    botId: ref.id,
    catalogRevision,
    catalogEpoch
  })
  if (!Number.isSafeInteger(token.revision) || token.revision < 0) {
    throw new Error('bot_avatar_home_unreadable')
  }
  return token
}

export type BotAvatarUploadRead = { png: string | null; verified: boolean }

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
  const { png, avatar } = await callBotRpc<{ png: string | null; avatar?: string | null }>(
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
