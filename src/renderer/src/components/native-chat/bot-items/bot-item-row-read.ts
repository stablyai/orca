// An item's read for its chat rows, which also settles the sent answers it shows the host has.
import type { BotRef } from '@/lib/bot-hosts'
import { isBotItemViewOpen } from '@/components/bots/items/use-bot-item-view'
import { showBotItem } from '@/components/bots/items/use-bot-items'
import { botItemEventId, type BotItem } from '../../../../../shared/bots/bot-items'
import {
  oldestUnmatchedBotItemPendingAfter,
  reconcileBotItemPendingComments
} from '../../../../../shared/bots/bot-item-pending-comments'

/** `key`: the item's pending comments. `after`: the newest event already read; a row needs the item,
 *  not its Activity, so later pages are read only to find a sent answer on. */
export async function readItemForRows(
  bot: BotRef,
  uid: string,
  key: string,
  after: string | undefined
): Promise<BotItem> {
  const sentAfter = oldestUnmatchedBotItemPendingAfter(key)
  // With nothing read yet, the newest page may be past a sent answer: start where it was sent.
  let cursor = after ?? (sentAfter ? botItemEventId(sentAfter) : undefined)
  for (;;) {
    const page = await showBotItem(bot, uid, cursor ? { after: cursor } : { newest: true })
    const { item, events, nextCursor } = page
    reconcileBotItemPendingComments(key, events, item.lastEventId, isBotItemViewOpen(bot, uid))
    if (!cursor || !nextCursor || oldestUnmatchedBotItemPendingAfter(key) === null) {
      return item
    }
    cursor = nextCursor
  }
}
