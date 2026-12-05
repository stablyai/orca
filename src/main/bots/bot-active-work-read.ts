// Reads a bot's live work for any of its turns: open items and the work record, cached for a few
// seconds per bot, since the work record checks each worker it lists.
import {
  BOT_ITEM_WAITING_IDLE_MS,
  type BotItem,
  isBotItemSnoozed
} from '../../shared/bots/bot-items'
import type { BotWorkerSummary } from '../../shared/bots/bot-work-list'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { type BotActiveWorkSection, botActiveWorkSection } from './bot-active-work'
import { botItemNothingRuns } from './bot-item-waiting-wake'
import type { BotItemRecord } from './bot-items-schema'
import { type BotItemAccess, botItemListScope } from './bot-item-access'

const FRESH_MS = 15_000
/** Items in progress or waiting read, newest first; the block shows at most 12 rows anyway. */
const WORKING_READ = 12
/** Needs you items are read whole, a page at a time, so the oldest ask is never the one cut. */
const PAGE = 100

type Listed = Pick<BotItemRecord, 'number' | 'lastActivityAt'>
type Shown = Parameters<typeof botActiveWorkSection>[0][number]

export type BotActiveWorkReads<R extends Listed = BotItemRecord> = {
  items: (
    status: 'needs_you' | 'working' | 'waiting',
    limit: number,
    cursor?: { at: number; number: number },
    oldestFirst?: boolean
  ) => Promise<{ items: R[]; counts: Partial<Record<BotItem['status'], number>> }>
  views: (items: readonly R[]) => Promise<Shown[]>
  /** Lighter views for items read only for the idle note: links and worker states. */
  wakeViews?: (items: readonly R[]) => Promise<Shown[]>
  /** The numbers of these items an active PR watch will wake the bot for. */
  prWatched?: (items: readonly R[]) => Promise<readonly number[]>
  workers: () => Promise<BotWorkerSummary[]>
}

type Cached = { at: number; section: Promise<BotActiveWorkSection>; pending: boolean }

/** The idle-only read's bound: pages of the oldest Waiting items, and idle ones found. It runs apart
 *  from the section's read and is reused this long, so it never holds the rows back. */
const IDLE_PAGES = 3
const IDLE_FOUND = 48
const IDLE_FRESH_MS = 60_000

type IdleRead = { items: Shown[]; read: readonly Listed[] }
const NO_IDLE: IdleRead = { items: [], read: [] }

/** Waiting items untouched for a day with nothing to wake them, oldest first, past `newest` (the
 *  rows' read): a page at a time, with light views, until enough are found or none are a day old. */
async function readIdleWaiting<R extends Listed>(
  reads: BotActiveWorkReads<R>,
  newest: readonly R[],
  now: number
): Promise<IdleRead> {
  const skip = new Set(newest.map(({ number }) => number))
  const cutoff = now - BOT_ITEM_WAITING_IDLE_MS
  const items: Shown[] = []
  const read: R[] = []
  let cursor: { at: number; number: number } | undefined
  for (let pages = 0; pages < IDLE_PAGES && items.length < IDLE_FOUND; pages += 1) {
    const page = await reads.items('waiting', PAGE, cursor, true)
    const dayOld = page.items.filter(
      ({ number, lastActivityAt }) => !skip.has(number) && lastActivityAt <= cutoff
    )
    const [views, watched] = await Promise.all([
      (reads.wakeViews ?? reads.views)(dayOld),
      reads.prWatched?.(dayOld) ?? []
    ])
    const watchedSet = new Set(watched)
    read.push(...dayOld)
    // An item that moved on between the list and its view is left to the next turn.
    items.push(
      ...views.filter(
        (item) =>
          item.status === 'waiting' &&
          !isBotItemSnoozed(item, now) &&
          botItemNothingRuns(item, now, watchedSet)
      )
    )
    const last = page.items.at(-1)
    if (!last || page.items.length < PAGE || last.lastActivityAt > cutoff) {
      break
    }
    cursor = { at: last.lastActivityAt, number: last.number }
  }
  return { items: items.slice(0, IDLE_FOUND), read }
}

/** A reader of the section, which rejects on a failure so the turn keeps what it last had.
 *  Concurrent or slow reads for the same bot coalesce onto the single in-flight read so a
 *  turn-note timeout never stacks overlapping scans. */
export function createBotActiveWorkReader() {
  const cache = new Map<string, Cached>()
  const idleReads = new Map<string, { at: number; value: IdleRead; pending: boolean }>()
  /** The last idle-only read for `key`, starting a fresh one in the background when it is old. */
  const idleWaiting = <R extends Listed>(
    key: string,
    reads: BotActiveWorkReads<R>,
    waiting: Awaited<ReturnType<BotActiveWorkReads<R>['items']>>,
    now: number
  ): IdleRead => {
    // The rows' read already has every Waiting item.
    if (waiting.items.length >= (waiting.counts.waiting ?? 0)) {
      idleReads.delete(key)
      return NO_IDLE
    }
    const last = idleReads.get(key)
    if (!last || (!last.pending && now - last.at >= IDLE_FRESH_MS)) {
      const next = { at: now, value: last?.value ?? NO_IDLE, pending: true }
      idleReads.set(key, next)
      void readIdleWaiting(reads, waiting.items, now).then(
        (value) => {
          next.value = value
          next.pending = false
        },
        () => {
          next.pending = false
        }
      )
    }
    return idleReads.get(key)!.value
  }
  return async <R extends Listed>(
    /** The bot and the scope its reads cover: one cache entry each. */
    key: string,
    reads: BotActiveWorkReads<R>,
    now?: number
  ): Promise<BotActiveWorkSection> => {
    const explicitNow = now !== undefined
    const startedAt = now ?? Date.now()
    const hit = cache.get(key)
    if (hit && (hit.pending || startedAt - hit.at < FRESH_MS)) {
      return hit.section
    }
    const section = (async () => {
      const needsYou: R[] = []
      let page = await reads.items('needs_you', PAGE)
      needsYou.push(...page.items)
      while (page.items.length === PAGE) {
        const last = page.items.at(-1)!
        page = await reads.items('needs_you', PAGE, {
          at: last.lastActivityAt,
          number: last.number
        })
        needsYou.push(...page.items)
      }
      const [working, waiting, workers] = await Promise.all([
        reads.items('working', WORKING_READ),
        reads.items('waiting', WORKING_READ),
        reads.workers()
      ])
      // Past the newest read, the oldest Waiting items, only for the idle note.
      const idle = idleWaiting(key, reads, waiting, startedAt)
      const [items, rowsWatched] = await Promise.all([
        reads.views([...needsYou, ...working.items, ...waiting.items]),
        reads.prWatched?.(waiting.items) ?? []
      ])
      return botActiveWorkSection(items, workers, {
        // Items the reads left out still count toward "N more".
        unread:
          Math.max(0, (working.counts.working ?? 0) - working.items.length) +
          Math.max(0, (waiting.counts.waiting ?? 0) - waiting.items.length) +
          Math.max(0, (page.counts.needs_you ?? 0) - needsYou.length),
        now: startedAt,
        prWatched: new Set(rowsWatched),
        idleOnly: idle.items,
        lookItemNumbers: new Set(
          [...working.items, ...waiting.items, ...idle.read].map(({ number }) => number)
        )
      })
    })()
    const entry: Cached = { at: startedAt, section, pending: true }
    cache.set(key, entry)
    // Mark settled when done; a failed read is evicted so the next turn retries immediately.
    void section.then(
      () => {
        entry.pending = false
        if (!explicitNow) {
          entry.at = Date.now()
        }
      },
      () => {
        entry.pending = false
        if (cache.get(key)?.section === section) {
          cache.delete(key)
        }
      }
    )
    return section
  }
}

const readers = new WeakMap<OrcaRuntimeService, ReturnType<typeof createBotActiveWorkReader>>()

/** What a turn's live work holds: whose items, and whether the bot's workers too. */
export type BotActiveWorkScope = { items: BotItemAccess; workers: boolean }

function scopeKey({ items, workers }: BotActiveWorkScope): string {
  return JSON.stringify([items.kind === 'everyone' ? '*' : items.accounts, workers])
}

/** The runtime's reads for a turn of one of `botId`'s chats. */
export function readBotActiveWork(
  runtime: OrcaRuntimeService,
  botId: string,
  scope: BotActiveWorkScope
): Promise<BotActiveWorkSection> {
  const reader = readers.get(runtime) ?? createBotActiveWorkReader()
  readers.set(runtime, reader)
  const people = botItemListScope(scope.items)
  return reader(`${botId}\n${scopeKey(scope)}`, {
    items: (status, limit, cursor, oldestFirst) =>
      runtime.botItems.store().list({
        botId,
        statuses: [status],
        ...people,
        limit,
        ...(cursor ? { cursor } : {}),
        ...(oldestFirst ? { oldestFirst } : {})
      }),
    views: (items) => runtime.botItems.views(items),
    wakeViews: (items) => runtime.botItems.wakeViews(items),
    prWatched: async (items) => {
      const watched = new Set(
        await runtime.botItems.store().prWatchedItemUids(items.map(({ uid }) => uid))
      )
      return items.flatMap(({ uid, number }) => (watched.has(uid) ? [number] : []))
    },
    workers: async () => (scope.workers ? runtime.botWork.listActive(botId) : [])
  })
}
