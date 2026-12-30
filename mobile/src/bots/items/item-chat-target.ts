// Which chat an item's "open chat" opens: its own, or another of its agent's chats by id (the one a
// linked wait's run woke), which is never taken for the Home chat unless it is the item's own.
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'

export type BotChatTarget = { chatId: string | null; home: boolean }

export function itemChatTarget(item: BotItem, chatId?: string): BotChatTarget {
  return !chatId || chatId === item.chat.id
    ? {
        chatId: item.chat.gone === true ? null : item.chat.id,
        home: item.chat.kind === 'home' || item.chat.gone === true
      }
    : { chatId, home: false }
}
