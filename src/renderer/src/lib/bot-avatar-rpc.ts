import { BOTS_AVATAR_VARIANTS_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../../shared/remote-runtime/paired-request-budget'
import { readBotHostStatus } from './bot-host-status'
import type { BotAvatarVariants, BotPictureRevision } from '../../../shared/bot-avatar'
import type { Bot } from '../../../shared/bot-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { pairedHostAvatarPng } from '@/components/bots/bot-avatar-upload'
import { type BotRef, botTarget, callBotRpc } from './bot-hosts'
import { stampBotHost } from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'

// A paired server closes the connection on a request over its frame limit. Only the desktop's own
// runtime is reached in-process; Orca Web's 'local' host is the server it is paired with.
function overPairedConnection(ref: BotRef): boolean {
  return botTarget(ref).kind !== 'local' || isWebClientLocation()
}

/** A square 512 px PNG (base64) becomes the bot's picture, kept in its home. With `revision`, refused
 *  (bot_avatar_changed) if another picture, color or outfit write landed since; send it only to a host
 *  with bots.avatar-revision.v3. */
export async function uploadBotAvatar(
  ref: BotRef,
  png: string,
  expected?: BotPictureRevision,
  variants?: BotAvatarVariants
): Promise<Bot> {
  try {
    const paired = overPairedConnection(ref)
    const params = {
      botId: ref.id,
      png: paired ? await pairedHostAvatarPng(png) : png,
      expectedAvatarRevision: expected?.revision,
      expectedAvatarEpoch: expected?.epoch,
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
