// One save of the bot settings picture: a mascot, or the kept picture (its image, or an emoji set back),
// noted in the picture ledger as acknowledged or failed. See use-bot-picture-setting.ts.
import { toast } from 'sonner'
import type { BotPictureValue } from '@/components/bots/avatars/BotPicturePicker'
import { botErrorMessage } from '@/components/bots/core/bot-presentation'
import { readBotAvatarPictures, readBotAvatarPng, uploadBotAvatar } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
import {
  noteBotPictureFailure,
  noteBotPictureSaved
} from '@/components/bots/avatars/bot-picture-ops'
import { dropSavedPicture } from '@/components/bots/avatars/avatar-generation-requests'
import {
  keepSavedPictureDescription,
  savedPictureDescription
} from '@/components/bots/avatars/generated-avatar-descriptions'
import { hasAvatarVariants, isUploadAvatar } from '../../../../../shared/bot-avatar'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import {
  choiceKey,
  PNG_DATA_URL_PREFIX,
  type KeptPicture,
  type SaveLoop
} from './bot-picture-setting-choices'

type SendContext = {
  bot: Bot
  live: SaveLoop
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
  setKept: (next: KeptPicture | null) => void
}

export async function sendBotPicture(
  choice: BotPictureValue,
  { bot, live, update, setKept }: SendContext
): Promise<boolean> {
  const key = botRefKey(bot)
  const acked = (saved: Bot | null): void => noteBotPictureSaved(key, saved)
  if (choice.kind === 'mascot') {
    const saved = await update({ avatar: choiceKey(choice, null) })
    acked(saved)
    return saved !== null
  }
  const target = live.kept
  if (!target) {
    return false
  }
  const png =
    target.png ??
    (isUploadAvatar(target.avatar) && live.src?.startsWith(PNG_DATA_URL_PREFIX)
      ? live.src.slice(PNG_DATA_URL_PREFIX.length)
      : null)
  if (!png) {
    // An emoji or the initial is set back directly; an upload is set only by sending its image.
    if (isUploadAvatar(target.avatar)) {
      noteBotPictureFailure(key)
      return false
    }
    const saved = await update({ avatar: target.avatar })
    acked(saved)
    return saved !== null
  }
  try {
    // Read before the upload: a picture put back keeps the caption saved with its earlier avatar.
    const known = savedPictureDescription({
      id: bot.id,
      hostId: bot.hostId,
      avatar: target.avatar
    })
    const saved = await uploadBotAvatar(bot, png, target.variants)
    acked(saved)
    keepSavedPictureDescription(saved, png, known)
    if (live.kept?.id === target.id) {
      dropSavedPicture(key, png)
      setKept({ ...target, avatar: saved.avatar, replaced: undefined })
    }
    return true
  } catch (error) {
    acked(null)
    toast.error(botErrorMessage(error))
    if (live.kept?.id === target.id && target.replaced !== undefined) {
      setKept(target.replaced)
    }
    return false
  }
}

export function pictureBeforeUpload(bot: Bot, live: SaveLoop) {
  const previous = live.kept
  const replacesUpload = isUploadAvatar(previous?.avatar ?? null)
  const shownPng = live.src?.startsWith(PNG_DATA_URL_PREFIX)
    ? live.src.slice(PNG_DATA_URL_PREFIX.length)
    : null
  const known = previous?.png ?? (replacesUpload ? shownPng : null)
  // Its bytes may still be loading: read them before the new upload overwrites them.
  const pending = !known && replacesUpload
  const picture = !pending
    ? Promise.resolve({ png: known, variants: previous?.variants })
    : hasAvatarVariants(previous?.avatar ?? null)
      ? readBotAvatarPictures(bot).catch(() => ({ png: null }))
      : readBotAvatarPng(bot).then(
          (png) => ({ png }),
          () => ({ png: null })
        )
  return { pending, picture }
}
