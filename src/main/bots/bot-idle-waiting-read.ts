// Waiting items the newest-first rows' read leaves out, read only for the idle note: the oldest
// Waiting items untouched for a day with nothing to wake them, a few pages at a time. Each read
// resumes where the last one stopped, so no idle item keeps its place forever, and a read is
// waited on only briefly and reused for a minute, so it never holds the rows back.
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { BOT_ITEM_WAITING_IDLE_MS, isBotItemSnoozed } from '../../shared/bots/bot-items'
import type { BotActiveWorkReads } from './bot-active-work-read'
import type { BotItemRecord } from './bot-items-schema'
import { botItemNothingRuns } from './bot-item-waiting-wake'

type Listed = Pick<BotItemRecord, 'number' | 'lastActivityAt'>
type Shown = Awaited<ReturnType<BotActiveWorkReads['views']>>[number]
type Cursor = { at: number; number: number }
type Page<R extends Listed> = Awaited<ReturnType<BotActiveWorkReads<R>['items']>>

/** Its bound: pages of 100 read, idle items found (as many as a note names), how long a read is
 *  reused, and how long a turn waits on a fresh one before going without. */
export const IDLE_WAITING_READ = { pages: 3, page: 100, found: 12, freshMs: 60_000, waitMs: 400 }
const KEYS_MAX = 500

export type IdleWaitingRead = { items: Shown[]; read: readonly Listed[] }
const NONE: IdleWaitingRead = { items: [], read: [] }

/** From `from` (the oldest when absent), past `newest`, until enough are found or none are a day
 *  old; `next` is where the following read resumes, absent when this one reached the end. */
async function readIdleWaiting<R extends Listed>(
  reads: BotActiveWorkReads<R>,
  newest: readonly R[],
  now: number,
  from: Cursor | undefined
): Promise<IdleWaitingRead & { next?: Cursor }> {
  const { pages, page: size, found } = IDLE_WAITING_READ
  const skip = new Set(newest.map(({ number }) => number))
  const cutoff = now - BOT_ITEM_WAITING_IDLE_MS
  const items: Shown[] = []
  const read: R[] = []
  let cursor = from
  let wrapped = false
  for (let count = 0; count < pages; count += 1) {
    const page = await reads.items('waiting', size, cursor, true)
    const dayOld = page.items.filter(
      ({ number, lastActivityAt }) => !skip.has(number) && lastActivityAt <= cutoff
    )
    const [views, watched] = await Promise.all([
      (reads.wakeViews ?? reads.views)(dayOld),
      // A failed PR-watch read counts each item as watched: none is said this time.
      reads.prWatched?.(dayOld).catch(() => dayOld.map(({ number }) => number)) ?? []
    ])
    const watchedSet = new Set(watched)
    read.push(...dayOld)
    // Once wrapped, an item this read already had is not had again.
    for (const { number } of dayOld) {
      skip.add(number)
    }
    // An item that moved on between the list and its view is left to the next read.
    items.push(
      ...views.filter(
        (item) =>
          item.status === 'waiting' &&
          !isBotItemSnoozed(item, now) &&
          botItemNothingRuns(item, now, watchedSet)
      )
    )
    if (items.length >= found) {
      const last = items[found - 1]!
      return {
        items: items.slice(0, found),
        read,
        next: { at: last.lastActivityAt, number: last.number }
      }
    }
    const last = page.items.at(-1)
    if (!last || page.items.length < size || last.lastActivityAt > cutoff) {
      // A read that resumed goes on from the oldest; one that started there is done.
      if (cursor === undefined || from === undefined || wrapped) {
        return { items, read }
      }
      wrapped = true
      cursor = undefined
      continue
    }
    cursor = { at: last.lastActivityAt, number: last.number }
  }
  return { items, read, next: cursor }
}

type Entry = {
  at: number
  value: IdleWaitingRead | null
  read: Promise<IdleWaitingRead>
  next?: Cursor
}

/** The idle-only read for a key (a bot and scope): a read under a minute old, else a fresh one,
 *  waited on briefly. A read that never ends is replaced once it is a minute old. */
export function createIdleWaitingReader() {
  const entries = new Map<string, Entry>()
  return <R extends Listed>(
    key: string,
    reads: BotActiveWorkReads<R>,
    waiting: Page<R>,
    now: number
  ): Promise<IdleWaitingRead> => {
    // The rows' read already has every Waiting item.
    if (waiting.items.length >= (waiting.counts.waiting ?? 0)) {
      entries.delete(key)
      return Promise.resolve(NONE)
    }
    let entry = entries.get(key)
    if (!entry || now - entry.at >= IDLE_WAITING_READ.freshMs) {
      const from = entry?.next
      const fresh: Entry = { at: now, value: null, read: Promise.resolve(NONE) }
      fresh.read = readIdleWaiting(reads, waiting.items, now, from).then(({ next, ...value }) => {
        fresh.value = value
        fresh.next = next
        return value
      })
      entries.delete(key)
      entries.set(key, fresh)
      if (entries.size > KEYS_MAX) {
        entries.delete(entries.keys().next().value ?? '')
      }
      entry = fresh
    }
    return entry.value
      ? Promise.resolve(entry.value)
      : withTimeout(entry.read, IDLE_WAITING_READ.waitMs, NONE)
  }
}
