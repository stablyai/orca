// Reads a bot's live work for any of its turns: open items and the work record, cached for a few
// seconds per bot, since the work record checks each worker it lists.
import { BOT_ITEM_WAITING_IDLE_MS, type BotItem } from '../../shared/bots/bot-items'
import type { BotWorkerSummary } from '../../shared/bots/bot-work-list'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { type BotActiveWorkSection, botActiveWorkSection } from './bot-active-work'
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

/** A reader of the section, which rejects on a failure so the turn keeps what it last had.
 *  Concurrent or slow reads for the same bot coalesce onto the single in-flight read so a
 *  turn-note timeout never stacks overlapping scans. */
export function createBotActiveWorkReader() {
  const cache = new Map<string, Cached>()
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
      const [working, waiting, waitingOldest, workers] = await Promise.all([
        reads.items('working', WORKING_READ),
        reads.items('waiting', WORKING_READ),
        // The oldest Waiting items, which the newest-first read leaves out once a bot has more than
        // it reads: one page, only for the idle note, never as rows.
        reads.items('waiting', PAGE, undefined, true),
        reads.workers()
      ])
      const newest = new Set(waiting.items.map(({ number }) => number))
      const dayOld = waitingOldest.items.filter(
        ({ number, lastActivityAt }) =>
          !newest.has(number) && lastActivityAt <= startedAt - BOT_ITEM_WAITING_IDLE_MS
      )
      const [items, dayOldViews, prWatched] = await Promise.all([
        reads.views([...needsYou, ...working.items, ...waiting.items]),
        (reads.wakeViews ?? reads.views)(dayOld),
        reads.prWatched?.([...waiting.items, ...dayOld]) ?? []
      ])
      return botActiveWorkSection(items, workers, {
        // Items the reads left out still count toward "N more".
        unread:
          Math.max(0, (working.counts.working ?? 0) - working.items.length) +
          Math.max(0, (waiting.counts.waiting ?? 0) - waiting.items.length) +
          Math.max(0, (page.counts.needs_you ?? 0) - needsYou.length),
        now: startedAt,
        prWatched: new Set(prWatched),
        // An item that moved on between the reads is left to the next turn's rows.
        idleOnly: dayOldViews.filter(({ status }) => status === 'waiting'),
        lookItemNumbers: new Set(
          [...working.items, ...waiting.items, ...dayOld].map(({ number }) => number)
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
