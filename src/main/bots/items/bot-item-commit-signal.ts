import {
  BOT_ITEM_SIGNAL_STATUSES,
  type BotItemCommitted
} from '../../../shared/bots/items/bot-item-committed'
import type { BotItemActor } from '../../../shared/bots/items/bot-items'

export function itemCommitSignal(
  row: Record<string, unknown> | undefined,
  itemId: string,
  eventId: number,
  kind: string,
  data: Record<string, unknown>,
  occurredAt: number,
  actor: BotItemActor
): BotItemCommitted | null {
  const target = kind === 'made' ? data.status : kind === 'status' ? data.to : null
  const status = BOT_ITEM_SIGNAL_STATUSES.find((value) => value === target)
  if (!status) {
    return null
  }
  return typeof row?.owner_bot_id === 'string' && typeof row.chat_id === 'string'
    ? {
        itemId,
        eventId,
        botId: row.owner_bot_id,
        chatId: row.chat_id,
        status,
        occurredAt,
        ...(actor.kind === 'bot' && actor.chatId === row.chat_id
          ? { fromOwningChat: true as const }
          : {})
      }
    : null
}
