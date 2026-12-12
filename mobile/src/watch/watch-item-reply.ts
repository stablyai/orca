import { commentOnBotItem, readBotItem } from '../bots/items/bot-item-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { WatchSuggestedItemReply } from './watch-contract'
import type { WatchSendResult } from './watch-gateway'
import {
  resolveWatchItemSuggestion,
  WATCH_ITEM_FREEFORM_SUGGESTION
} from './watch-item-suggestions'

export async function sendWatchItemReply(
  client: RpcClient,
  id: string,
  text: string,
  requestId: string,
  suggested?: WatchSuggestedItemReply
): Promise<WatchSendResult> {
  if (suggested) {
    const live = await readBotItem(client, id, { newest: true })
    if (live.kind !== 'read') {
      return { outcome: 'unavailable' }
    }
    const answer =
      live.value.item.uid === id
        ? resolveWatchItemSuggestion(live.value.item, live.value.events, suggested)
        : null
    if (!answer) {
      return { outcome: 'rejected', detail: 'That question changed' }
    }
    text = answer
  }
  const result = await commentOnBotItem(client, id, text, {
    requestId,
    ...(suggested?.askId === WATCH_ITEM_FREEFORM_SUGGESTION
      ? { plain: true }
      : suggested
        ? { questionId: suggested.askId }
        : {})
  })
  if (result.kind === 'done') {
    const value = result.result
    const messageId =
      value && typeof value === 'object' && 'eventId' in value && typeof value.eventId === 'string'
        ? value.eventId
        : undefined
    return { outcome: 'accepted', ...(messageId ? { messageId } : {}) }
  }
  return {
    outcome:
      result.kind === 'refused' ? 'rejected' : result.kind === 'unknown' ? 'unknown' : 'unavailable'
  }
}
