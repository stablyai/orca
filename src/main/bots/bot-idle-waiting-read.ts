// Waiting items the newest-first rows' read leaves out, read only for the idle note: one page of the
// oldest Waiting items at a time, with light views. Each read resumes where the last one stopped and
// wraps to the oldest at the end, so every idle item comes up in turn; a turn waits on it only
// briefly, and at most one read runs per bot and scope.
import { withTimeoutResult } from '../../shared/concurrency/promise-timeout-fallback'
import { BOT_ITEM_WAITING_IDLE_MS, isBotItemSnoozed } from '../../shared/bots/bot-items'
import type { BotActiveWorkReads } from './bot-active-work-read'
import type { BotItemRecord } from './bot-items-schema'
import { botItemNothingRuns } from './bot-item-waiting-wake'

type Listed = Pick<BotItemRecord, 'number' | 'lastActivityAt'>
type Shown = Awaited<ReturnType<BotActiveWorkReads['views']>>[number]
type Cursor = { at: number; number: number }
type Page<R extends Listed> = Awaited<ReturnType<BotActiveWorkReads<R>['items']>>

/** Its bound: items a read lists, idle items it keeps (as many as a note names), how long a turn
 *  waits on it, and when a read that never ended is given up. */
export const IDLE_WAITING_READ = {
  page: 50,
  found: 12,
  waitMs: 400,
  /** A read that ended late is had only this soon after it started (the next section's read), so
   *  it never speaks for a state long gone; items the bot touched since are rows, not idle. */
  lateMs: 30_000,
  abandonMs: 60_000
}
const KEYS_MAX = 500

/** `read`: every item this read had, idle or not. */
export type IdleWaitingRead = { items: Shown[]; read: readonly Listed[] }
const NONE: IdleWaitingRead = { items: [], read: [] }

/** One page from `from` (the oldest when absent), past `newest`; `next` is where the following read
 *  starts, absent when this one reached the end. */
async function readIdleWaiting<R extends Listed>(
  reads: BotActiveWorkReads<R>,
  newest: readonly R[],
  now: number,
  from: Cursor | undefined
): Promise<IdleWaitingRead & { next?: Cursor }> {
  const { page: size, found } = IDLE_WAITING_READ
  const skip = new Set(newest.map(({ number }) => number))
  const cutoff = now - BOT_ITEM_WAITING_IDLE_MS
  const page = await reads.items('waiting', size, from, { oldestFirst: true, counts: false })
  const read = page.items.filter(
    ({ number, lastActivityAt }) => !skip.has(number) && lastActivityAt <= cutoff
  )
  const [views, watched] = await Promise.all([
    (reads.wakeViews ?? reads.views)(read),
    // A failed PR-watch read counts each item as watched: none is said this time.
    reads.prWatched?.(read).catch(() => read.map(({ number }) => number)) ?? []
  ])
  const watchedSet = new Set(watched)
  // An item that moved on between the list and its view is left to the next read.
  const idle = views.filter(
    (item) =>
      item.status === 'waiting' &&
      !isBotItemSnoozed(item, now) &&
      botItemNothingRuns(item, now, watchedSet)
  )
  const end = page.items.at(-1)
  const more = Boolean(end && page.items.length === size && end.lastActivityAt <= cutoff)
  if (idle.length >= found) {
    const last = idle[found - 1]!
    const kept = idle.slice(0, found)
    const keptNumbers = new Set(kept.map(({ number }) => number))
    // Items past the last one kept are read again next time, so they don't count as had.
    return {
      items: kept,
      read: read.filter(
        (item) =>
          keptNumbers.has(item.number) ||
          item.lastActivityAt < last.lastActivityAt ||
          (item.lastActivityAt === last.lastActivityAt && item.number <= last.number)
      ),
      ...(idle.length > found || more
        ? { next: { at: last.lastActivityAt, number: last.number } }
        : {})
    }
  }
  return more && end
    ? { items: idle, read, next: { at: end.lastActivityAt, number: end.number } }
    : { items: idle, read }
}

type Result = IdleWaitingRead & { next?: Cursor }
type Run = { at: number; read: Promise<Result> }
/** `latest`: the newest read started; only it moves the cursor. `late`: its result, had by no turn
 *  because it ended after the turn stopped waiting, for the next turn while fresh. */
type Entry = { next?: Cursor; latest?: Run; running?: Run; late?: { run: Run; result: Result } }

/** The idle-only read for a key (a bot and scope): a result no turn has had yet, else the read
 *  running, else a fresh one, waited on briefly. The cursor moves only once a turn has the result. */
export function createIdleWaitingReader() {
  const entries = new Map<string, Entry>()
  const had = (entry: Entry, run: Run, { next, ...value }: Result): IdleWaitingRead => {
    if (entry.latest === run) {
      entry.next = next
      entry.late = undefined
    }
    return value
  }
  return async <R extends Listed>(
    key: string,
    reads: BotActiveWorkReads<R>,
    waiting: Page<R>,
    now: number
  ): Promise<IdleWaitingRead> => {
    // The rows' read already has every Waiting item.
    if (waiting.items.length >= (waiting.counts.waiting ?? 0)) {
      entries.delete(key)
      return NONE
    }
    const entry = entries.get(key) ?? {}
    entries.delete(key)
    entries.set(key, entry)
    if (entries.size > KEYS_MAX) {
      entries.delete(entries.keys().next().value ?? '')
    }
    const { late } = entry
    if (late && now - late.run.at <= IDLE_WAITING_READ.lateMs) {
      return had(entry, late.run, late.result)
    }
    entry.late = undefined
    if (!entry.running || now - entry.running.at >= IDLE_WAITING_READ.abandonMs) {
      const run: Run = { at: now, read: readIdleWaiting(reads, waiting.items, now, entry.next) }
      entry.latest = run
      entry.running = run
      void run.read.then(
        (result) => {
          if (entry.running === run) {
            entry.running = undefined
            entry.late = { run, result }
          }
        },
        () => {
          if (entry.running === run) {
            entry.running = undefined
          }
        }
      )
    }
    const run = entry.running
    const result = await withTimeoutResult(run.read, IDLE_WAITING_READ.waitMs)
    return result.ok ? had(entry, run, result.value) : NONE
  }
}
