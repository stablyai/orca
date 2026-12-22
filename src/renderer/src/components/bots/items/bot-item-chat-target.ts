import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'

export type BotItemChatTarget = {
  sessionId: string | null
  isHome: boolean
  gone: boolean
  /** Set only by a click-time resolution (`bots.items.chatOpenTarget`): the saved chat was closed,
   *  so the link fell to the bot's current Home Chat, as item mail routes. */
  closedHome?: boolean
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
