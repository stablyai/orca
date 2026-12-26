import type { Bot } from '../../../../../shared/bot-types'
import {
  isBotItemSnoozed,
  parseBotItemEventId,
  type BotItem
} from '../../../../../shared/bots/items/bot-items'
import { botItemChatTarget } from '@/components/bots/items/bot-item-chat-target'

function askedAt(item: BotItem): number {
  return parseBotItemEventId(item.question?.eventId ?? '') ?? 0
}

/** The items whose open question `sessionId`'s chat keeps pinned: Needs you with a question line
 *  (`--ask`), belonging to that chat and not snoozed. Oldest ask first, so a new one never takes the
 *  place of the one being answered. */
export function pinnedBotQuestionItems(
  bot: Pick<Bot, 'chatSessionId'>,
  sessionId: string,
  items: readonly BotItem[],
  now: number
): BotItem[] {
  return items
    .filter(
      (item) =>
        item.status === 'needs_you' &&
        Boolean(item.question?.decisions?.length) &&
        !isBotItemSnoozed(item, now) &&
        botItemChatTarget(bot, item).sessionId === sessionId
    )
    .sort((a, b) => askedAt(a) - askedAt(b))
}
