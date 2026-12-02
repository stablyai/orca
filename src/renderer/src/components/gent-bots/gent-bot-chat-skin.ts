// A bot's chat wears the Gent Bots screen's look wherever it opens, a workspace tab included: the root carries
// the bot's colour and name, and gent-bots.css reads them back with attr().
import { useMemo } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { DEFAULT_BOT_AVATAR_COLOR } from '../../../../shared/bots/bot-avatar-color'
import { useGentBotShape } from './gent-bot-faces'
import './gent-bots.css'

type ChatSkin = Record<`data-${string}`, string>

const NO_SKIN: ChatSkin = {}

export function useGentBotChatSkin(
  bot: (BotRef & Pick<Bot, 'name' | 'avatarColor'>) | null
): ChatSkin {
  const face = useGentBotShape(bot)
  // The bubbles take the face's colour, so a chat matches the face beside it.
  const color = face?.color ?? bot?.avatarColor ?? DEFAULT_BOT_AVATAR_COLOR
  const name = bot?.name ?? null
  return useMemo(
    () =>
      name === null
        ? NO_SKIN
        : {
            'data-gent-bot-chat': '',
            'data-gent-bot-color': color,
            'data-gent-composer-placeholder': `Message ${name}`
          },
    [name, color]
  )
}
