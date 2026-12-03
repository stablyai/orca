// The host's side of Activity's mark prunes (`bots.items.owner.mark` `prune`): a device names items whose marks it
// thinks no longer decide anything, and the host drops only what its own items say no longer does.
import type { Bot } from '../../../../shared/bot-types'
import { botItemStaleDays } from '../../../../shared/bots/bot-item-groups'
import { isBotItemSnoozed, isBotItemStale } from '../../../../shared/bots/bot-items'
import {
  prunedBotItemActivityMark,
  type BotItemActivityMark,
  type BotItemMarkFacts
} from '../../../../shared/bots/bot-item-activity-marks'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'

type Marks = Readonly<Record<string, BotItemActivityMark>>

/**
 * `marks` with each named item's mark reduced to what still decides something, read from the items as they are
 * now. Run inside the bot's write queue, so no other mark write lands between this read and its write. An items
 * read that fails prunes nothing: the call's own edits still land.
 */
export async function prunedBotItemActivityMarks(
  marks: Marks,
  uids: readonly string[],
  bot: Pick<Bot, 'id' | 'itemsSeen' | 'itemsStale'>,
  store: () => BotItemsRemote,
  now = Date.now()
): Promise<Marks> {
  const marked = uids.filter((uid) => Object.hasOwn(marks, uid))
  if (marked.length === 0) {
    return marks
  }
  let rows: Awaited<ReturnType<BotItemsRemote['markFacts']>>
  try {
    rows = await store().markFacts(bot.id, marked)
  } catch (error) {
    console.warn('[bots] items: reading items for Activity mark prunes failed; pruned none', error)
    return marks
  }
  const staleDays = botItemStaleDays(bot.itemsStale)
  const facts = new Map<string, BotItemMarkFacts>()
  for (const row of rows) {
    if (row.status === 'needs_you') {
      const item = { ...row, links: [] }
      const listed = !isBotItemSnoozed(item, now) && !isBotItemStale(item, staleDays, now)
      facts.set(row.uid, { othersLast: row.othersLastEventId, listed })
    }
  }
  let next: Record<string, BotItemActivityMark> | null = null
  for (const uid of marked) {
    // An item missing from the rows has left Needs you, been deleted, or is another bot's.
    const pruned = prunedBotItemActivityMark(marks[uid], facts.get(uid) ?? null, bot.itemsSeen ?? 0)
    if (pruned === marks[uid]) {
      continue
    }
    next ??= { ...marks }
    if (pruned) {
      next[uid] = pruned
    } else {
      delete next[uid]
    }
  }
  return next ?? marks
}
