// The host's side of Activity's mark prunes (`bots.items.owner.mark` `prune`): a device names items whose marks it
// thinks no longer decide anything, and the host drops only what its own items say no longer does.
import type { Bot } from '../../../../shared/bot-types'
import { botItemStaleDays } from '../../../../shared/bots/bot-item-groups'
import { isBotItemSnoozed, isBotItemStale } from '../../../../shared/bots/bot-items'
import {
  prunedBotItemActivityMark,
  type BotItemActivityMark
} from '../../../../shared/bots/bot-item-activity-marks'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'

type Marks = Readonly<Record<string, BotItemActivityMark>>
export type BotItemMarkFactRow = Awaited<ReturnType<BotItemsRemote['markFacts']>>[number]

/** How long a prune waits on the items read: a cold store fails it (retried later) rather than holding the bot's
 *  other mark writes behind it. */
export const BOT_ITEM_MARK_FACTS_TIMEOUT_MS = 1_000

const markWrites = new Map<string, Promise<void>>()

/**
 * Runs `write` after the bot's earlier mark writes. Every write of a bot's marks goes through here, so a prune's
 * items read and its write have no other mark write between them; other bots, and the bot's other settings, never
 * wait on it.
 */
export function withBotItemMarkWrites<T>(botId: string, write: () => Promise<T>): Promise<T> {
  const run = (markWrites.get(botId) ?? Promise.resolve()).then(write)
  const tail = run.then(
    () => {},
    () => {}
  )
  markWrites.set(botId, tail)
  void tail.then(() => {
    if (markWrites.get(botId) === tail) {
      markWrites.delete(botId)
    }
  })
  return run
}

/** The named items' facts by uid, or null when the read failed or outlasted `timeoutMs`: nothing is verified. */
export async function readBotItemMarkFacts(
  store: () => BotItemsRemote,
  botId: string,
  uids: readonly string[],
  timeoutMs = BOT_ITEM_MARK_FACTS_TIMEOUT_MS
): Promise<ReadonlyMap<string, BotItemMarkFactRow> | null> {
  if (uids.length === 0) {
    return new Map()
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const rows = await Promise.race([
      store().markFacts(botId, uids),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
        timer.unref?.()
      })
    ])
    if (!rows) {
      console.warn('[bots] items: reading items for Activity mark prunes timed out; pruned none')
      return null
    }
    return new Map(rows.map((row) => [row.uid, row]))
  } catch (error) {
    console.warn('[bots] items: reading items for Activity mark prunes failed; pruned none', error)
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `marks` with each named item's mark reduced to what its item, as `facts` read it, says still decides something:
 * all of it once the item left Needs you, and an unread a newer event passed or on an item with no row (snoozed or
 * stale at `now`). A read the bot's cursor covers is kept while the item is in Needs you: a device whose open visit
 * holds an older cursor still reads the row by that mark.
 */
export function prunedBotItemActivityMarks(
  marks: Marks,
  uids: readonly string[],
  facts: ReadonlyMap<string, BotItemMarkFactRow>,
  bot: Pick<Bot, 'itemsStale'>,
  now: number
): Marks {
  const staleDays = botItemStaleDays(bot.itemsStale)
  let next: Record<string, BotItemActivityMark> | null = null
  for (const uid of uids) {
    if (!Object.hasOwn(marks, uid)) {
      continue
    }
    // An item missing from the rows has been deleted or is another bot's.
    const row = facts.get(uid)
    const item = row ? { ...row, links: [] } : null
    const pruned = prunedBotItemActivityMark(
      marks[uid],
      item?.status === 'needs_you'
        ? {
            othersLast: item.othersLastEventId,
            listed: !isBotItemSnoozed(item, now) && !isBotItemStale(item, staleDays, now)
          }
        : null,
      null
    )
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
