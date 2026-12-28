// The bot settings picture's tile color and outfit: each pick saves on its own after a pause (see
// useBotLookSave), and each save's revision goes to the picture ledger, so a picture generated meanwhile
// requires it.
import { noteBotPictureSaved } from '@/components/bots/avatars/bot-picture-ops'
import { botHostHas } from '@/lib/bot-host-status'
import { BOTS_AVATAR_REVISION_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { botRefKey } from '@/lib/bot-hosts'
import { beginBotHostUpdate } from '@/lib/bot-host-refresh'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import {
  wornBotOutfit,
  type BotAvatarOutfit
} from '../../../../../shared/bots/avatars/bot-avatar-outfit'
import { useBotPictureSrc } from '@/components/bots/avatars/bot-avatar-motion'
import { useBotAvatarLook } from '@/components/bots/avatars/bot-avatar-image'
import { isUploadAvatar } from '#shared/bot-avatar'
import {
  BOT_PICTURE_SAVE_DELAY_MS,
  PNG_DATA_URL_PREFIX,
  type KeptPicture
} from './bot-picture-setting-choices'
import { useBotLookSave } from './use-bot-look-save'

export function useBotPictureLook(
  bot: Bot,
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
): {
  /** The mascot's tile color shown; null is its own sky blue. */
  color: string | null
  pickColor: (color: string | null) => void
  /** What the mascot wears shown; null is nothing. */
  outfit: BotAvatarOutfit | null
  pickOutfit: (outfit: BotAvatarOutfit | null) => void
  /** Saves a pick still waiting on its pause (Settings closing). */
  flush: () => void
} {
  const key = botRefKey(bot)
  const look = useBotLookSave(
    key,
    (updates) =>
      update({
        ...updates,
        ...(botHostHas(bot.hostId, BOTS_AVATAR_REVISION_RUNTIME_CAPABILITY)
          ? { lookAtRevision: bot.avatarRevision ?? 0, lookAtEpoch: bot.avatarRevisionEpoch }
          : {})
      }).then((saved) => {
        noteBotPictureSaved(key, saved)
        return saved
      }),
    BOT_PICTURE_SAVE_DELAY_MS,
    () => beginBotHostUpdate(bot.hostId)
  )
  const { picked } = look
  return {
    color:
      picked && 'avatarColor' in picked ? (picked.avatarColor ?? null) : (bot.avatarColor ?? null),
    pickColor: (color) => {
      look.pick({ avatarColor: color })
    },
    outfit: wornBotOutfit(
      picked && 'avatarOutfit' in picked ? picked.avatarOutfit : bot.avatarOutfit
    ),
    pickOutfit: (outfit) => {
      look.pick({ avatarOutfit: outfit })
    },
    flush: look.flush
  }
}

// Keep the still separate from the displayed animation so Undo never sends a GIF as a PNG.
export function useKeptPicture(bot: Bot, kept: KeptPicture | null) {
  const loaded = useBotAvatarLook({
    id: bot.id,
    hostId: bot.hostId,
    avatar: kept?.png ? null : (kept?.avatar ?? null)
  })
  // Saves and Undo send this src as the kept upload's PNG, so an earlier version's held picture is not it.
  const own = loaded.held ? null : loaded
  const src = kept?.png ? `${PNG_DATA_URL_PREFIX}${kept.png}` : (own?.poster ?? own?.src ?? null)
  const variants = kept?.png ? kept.variants : own?.variants
  const preview = useBotPictureSrc(src, variants)
  const poster =
    kept?.png ??
    (isUploadAvatar(kept?.avatar ?? null) && src?.startsWith(PNG_DATA_URL_PREFIX)
      ? src.slice(PNG_DATA_URL_PREFIX.length)
      : null)
  return { src, poster, variants, preview }
}
