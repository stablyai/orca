import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItem } from '../../../../../../shared/bots/items/bot-items'

export type BotItemChatTarget = {
  sessionId: string | null
  isHome: boolean
  gone: boolean
}

/** Chat session an item's Chat link opens: its own chat while it exists, else the bot's Home Chat
 *  (matching item mail routing once the original chat is deleted). */
export function botItemChatTarget(
  bot: Pick<Bot, 'chatSessionId'>,
  item: Pick<BotItem, 'chat'>
): BotItemChatTarget {
  const gone = item.chat.gone === true
  const sessionId = gone ? (bot.chatSessionId ?? null) : item.chat.id
  return {
    sessionId,
    isHome: item.chat.kind === 'home' || (gone && Boolean(bot.chatSessionId)),
    gone
  }
}
