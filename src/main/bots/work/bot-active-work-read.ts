// Reads a bot's live work for any of its turns: open items and the work record, cached for a few
// seconds per bot, since the work record checks each worker it lists.
import {
  BOT_ITEM_DAY_MS,
  BOT_ITEM_DEFAULT_STALE_DAYS,
  isBotItemStale,
  type BotItem
} from '../../../shared/bots/items/bot-items'
import { botItemStaleDays } from '../../../shared/bots/bot-item-groups'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { BotAgent } from '../../../shared/bot-types'
import type { BotWorkerSummary } from '../../../shared/bots/work/bot-work-list'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  BOT_ACTIVE_WORK,
  type BotActiveWorkSection,
  botActiveWorkSection
} from '../chats/bot-active-work'
import type { BotItemRecentComments } from '../items/bot-item-activity-note'
import type { BotItemRecord } from '../items/bot-items-schema'
import { type BotItemAccess, botItemListScope } from '../items/bot-item-access'

const FRESH_MS = 15_000
const MAX_CACHE_ENTRIES = 128
// Cursors are two numbers per scope; keep a wider bound so rotating scopes never starve Planned scans.
const MAX_PLANNED_CURSORS = 2048
/** Items in progress or waiting read, newest first; the block shows at most 12 rows anyway. */
const WORKING_READ = BOT_ACTIVE_WORK.rows
/** Max Planned pages read per refresh while skipping open-work items; if hit, the next refresh resumes there. */
const PLANNED_SCAN_PAGES = 4
/** Needs you items are read whole, a page at a time, so the oldest ask is never the one cut. */
const PAGE = 100

type Listed = Pick<BotItemRecord, 'number' | 'lastActivityAt'> &
  Partial<Pick<BotItemRecord, 'snoozedUntil'>>
/** The turn the section is for: its agent quotes titles its own way, and is given its own CLI name. */
export type BotActiveWorkTurn = { agent?: BotAgent; cliCommand?: string }
type Shown = Parameters<typeof botActiveWorkSection>[0][number]

export type BotActiveWorkItemOptions = {
  order?: 'desc' | 'asc'
  activeAtMost?: number
  unsnoozedAt?: number
  skipCounts?: boolean
}

export type BotActiveWorkReads<R extends Listed = BotItemRecord> = {
  revision: () => number
  items: (
    status: 'needs_you' | 'working' | 'waiting' | 'planned',
    limit: number,
    cursor?: { at: number; number: number },
    options?: BotActiveWorkItemOptions
  ) => Promise<{
    items: R[]
    counts: Partial<Record<BotItem['status'], number>>
    statusEvents?: Record<string, number>
    recentComments?: BotItemRecentComments
  }>
  views: (items: readonly R[]) => Promise<Shown[]>
  workers: () => Promise<BotWorkerSummary[]>
  staleDays?: number | null
  turn?: BotActiveWorkTurn
}

type PlannedCursor = { at: number; number: number }
type Cached = {
  revision: number
  wallAt: number
  monoAt: number
  section: Promise<BotActiveWorkSection>
  explicitNow: boolean
}

const monotonicNow = (): number =>
  typeof performance !== 'undefined' ? performance.now() : Date.now()
const withinFresh = (now: number, at: number): boolean => now >= at && now - at < FRESH_MS
const isFresh = (entry: Cached, wallNow: number, monoNow: number): boolean =>
  withinFresh(wallNow, entry.wallAt) && (entry.explicitNow || withinFresh(monoNow, entry.monoAt))

/** Concurrent or slow reads for the same bot coalesce onto the single in-flight read so a
 *  turn-note timeout never stacks overlapping scans. */
export function createBotActiveWorkReader() {
  const cache = new Map<string, Cached>()
  const inFlight = new Map<string, Pick<Cached, 'section' | 'revision'>>()
  const plannedCursors = new BoundedMap<string, PlannedCursor>({ maxEntries: MAX_PLANNED_CURSORS })
  let expiryTimer: ReturnType<typeof setTimeout> | null = null

  const pruneAndCap = (wallNow: number, monoNow: number, explicitNow: boolean): void => {
    for (const [entryKey, entry] of cache) {
      if (entry.explicitNow === explicitNow && !isFresh(entry, wallNow, monoNow)) {
        cache.delete(entryKey)
      }
    }
    for (const entryKey of cache.keys()) {
      if (cache.size <= MAX_CACHE_ENTRIES) {
        break
      }
      cache.delete(entryKey)
    }
  }

  const scheduleExpiry = (): void => {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer)
      expiryTimer = null
    }
    let nextExpireAt = Number.POSITIVE_INFINITY
    for (const entry of cache.values()) {
      if (!entry.explicitNow) {
        nextExpireAt = Math.min(nextExpireAt, entry.monoAt + FRESH_MS)
      }
    }
    if (nextExpireAt === Number.POSITIVE_INFINITY) {
      return
    }
    expiryTimer = setTimeout(
      () => {
        expiryTimer = null
        pruneAndCap(Date.now(), monotonicNow(), false)
        scheduleExpiry()
      },
      Math.max(1, Math.min(FRESH_MS, nextExpireAt - monotonicNow()))
    )
    expiryTimer.unref?.()
  }

  return async function read<R extends Listed>(
    /** The bot and the scope its reads cover: one cache entry each. */
    key: string,
    reads: BotActiveWorkReads<R>,
    now?: number
  ): Promise<BotActiveWorkSection> {
    const revision = reads.revision()
    const active = inFlight.get(key)
    if (active) {
      if (active.revision === revision) {
        return active.section
      }
      // Wait out a pre-write scan without reusing its result or stacking another scan beside it.
      await active.section.catch(() => undefined)
      return read(key, reads, now)
    }
    const explicitNow = now !== undefined
    const startedAt = now ?? Date.now()
    const monoNow = monotonicNow()
    pruneAndCap(startedAt, monoNow, explicitNow)
    const hit = cache.get(key)
    if (hit && hit.revision === revision && isFresh(hit, startedAt, monoNow)) {
      cache.delete(key)
      cache.set(key, hit)
      return hit.section
    }
    const resumePlannedCursor = plannedCursors.get(key)
    let nextPlannedCursor: PlannedCursor | undefined
    const section = (async () => {
      const needsYou: R[] = []
      const visible = { unsnoozedAt: startedAt }
      let page = await reads.items('needs_you', PAGE, undefined, visible)
      const needsYouComments = page.recentComments
      needsYou.push(...page.items)
      while (page.items.length === PAGE) {
        const last = page.items.at(-1)!
        page = await reads.items(
          'needs_you',
          PAGE,
          { at: last.lastActivityAt, number: last.number },
          visible
        )
        needsYou.push(...page.items)
      }
      const staleDays =
        reads.staleDays === undefined ? BOT_ITEM_DEFAULT_STALE_DAYS : reads.staleDays
      const plannedCutoff = staleDays === null ? null : startedAt - staleDays * BOT_ITEM_DAY_MS
      const emptyPlanned: { items: R[]; counts: Partial<Record<BotItem['status'], number>> } = {
        items: [],
        counts: {}
      }
      const [working, waiting, planned, workers] = await Promise.all([
        reads.items('working', WORKING_READ),
        reads.items('waiting', WORKING_READ),
        plannedCutoff === null
          ? Promise.resolve(emptyPlanned)
          : reads.items('planned', WORKING_READ, resumePlannedCursor, {
              order: 'asc',
              activeAtMost: plannedCutoff,
              skipCounts: true
            }),
        reads.workers()
      ])
      const plannedEffectiveAt = (item: R): number =>
        item.snoozedUntil != null
          ? Math.max(item.lastActivityAt, item.snoozedUntil)
          : item.lastActivityAt
      // Filter before views() so non-stale or snoozed Planned rows never pay link/worker hydration.
      const plannedCandidates = (rows: readonly R[]): R[] =>
        plannedCutoff === null
          ? []
          : rows.filter(
              (item) =>
                item.lastActivityAt <= plannedCutoff &&
                (item.snoozedUntil == null || item.snoozedUntil <= plannedCutoff)
            )
      const seen = new Set<number>()
      const takeUnique = (rows: readonly R[]): R[] =>
        rows.filter((item) => !seen.has(item.number) && (seen.add(item.number), true))
      const toView = takeUnique([
        ...needsYou,
        ...working.items,
        ...waiting.items,
        ...plannedCandidates(planned.items)
      ])
      const initialViews = toView.length === 0 ? [] : await reads.views(toView)
      const nonPlannedViews = initialViews.filter((item) => item.status !== 'planned')
      const stalePlannedViews = initialViews.filter(
        (item) => item.status === 'planned' && isBotItemStale(item, staleDays, startedAt)
      )
      let lastPage = planned.items
      let pages = 1
      let cursor = resumePlannedCursor
      while (
        plannedCutoff !== null &&
        lastPage.length === WORKING_READ &&
        stalePlannedViews.length < WORKING_READ &&
        pages < PLANNED_SCAN_PAGES
      ) {
        const last = lastPage.at(-1)!
        const nextCursor: PlannedCursor = { at: plannedEffectiveAt(last), number: last.number }
        if (cursor && nextCursor.at === cursor.at && nextCursor.number === cursor.number) {
          break
        }
        cursor = nextCursor
        const next = await reads.items('planned', WORKING_READ, cursor, {
          order: 'asc',
          activeAtMost: plannedCutoff,
          skipCounts: true
        })
        pages += 1
        lastPage = next.items
        const candidates = takeUnique(plannedCandidates(next.items))
        if (candidates.length > 0) {
          for (const view of await reads.views(candidates)) {
            if (view.status !== 'planned') {
              nonPlannedViews.push(view)
            } else if (isBotItemStale(view, staleDays, startedAt)) {
              stalePlannedViews.push(view)
            }
          }
        }
      }
      if (
        plannedCutoff !== null &&
        lastPage.length === WORKING_READ &&
        stalePlannedViews.length < WORKING_READ &&
        pages >= PLANNED_SCAN_PAGES
      ) {
        const last = lastPage.at(-1)!
        const nextCursor: PlannedCursor = { at: plannedEffectiveAt(last), number: last.number }
        if (!cursor || nextCursor.at !== cursor.at || nextCursor.number !== cursor.number) {
          nextPlannedCursor = nextCursor
        }
      }
      const shownStalePlanned = stalePlannedViews.slice(0, WORKING_READ)
      const items = [...nonPlannedViews, ...shownStalePlanned]
      const plannedTotal =
        planned.counts.planned ??
        working.counts.planned ??
        waiting.counts.planned ??
        page.counts.planned ??
        0
      return botActiveWorkSection(items, workers, {
        // Items the reads left out still count toward "N more".
        unread:
          Math.max(0, (working.counts.working ?? 0) - working.items.length) +
          Math.max(0, (waiting.counts.waiting ?? 0) - waiting.items.length) +
          Math.max(0, (page.counts.needs_you ?? 0) - needsYou.length),
        unreadPlanned: Math.max(0, plannedTotal - shownStalePlanned.length),
        now: startedAt,
        statusEvents: working.statusEvents,
        recentComments: needsYouComments
          ? { ...needsYouComments, ...working.recentComments, ...waiting.recentComments }
          : undefined,
        staleDays,
        ...reads.turn
      })
    })()
    inFlight.set(key, { section, revision })
    // Cache settled reads separately from in-flight deduplication; a failed read leaves no cache entry.
    void section.then(
      () => {
        if (inFlight.get(key)?.section === section) {
          inFlight.delete(key)
        }
        if (nextPlannedCursor) {
          plannedCursors.set(key, nextPlannedCursor)
        } else {
          plannedCursors.delete(key)
        }
        const wallAt = explicitNow ? startedAt : Date.now()
        const monoAt = monotonicNow()
        cache.delete(key)
        cache.set(key, { wallAt, monoAt, section, explicitNow, revision })
        pruneAndCap(wallAt, monoAt, explicitNow)
        if (!explicitNow && expiryTimer === null) {
          scheduleExpiry()
        }
      },
      () => {
        if (inFlight.get(key)?.section === section) {
          inFlight.delete(key)
        }
      }
    )
    return section
  }
}

const readers = new WeakMap<OrcaRuntimeService, ReturnType<typeof createBotActiveWorkReader>>()

/** What a turn's live work holds: whose items, and whether the bot's workers too. */
export type BotActiveWorkScope = { items: BotItemAccess; workers: boolean; owner?: boolean }

const scopeKey = ({ items, workers, owner }: BotActiveWorkScope): string =>
  JSON.stringify([items.kind === 'everyone' ? '*' : items.accounts, workers, owner])

/** The runtime's reads for a turn of one of `botId`'s chats. */
export function readBotActiveWork(
  runtime: OrcaRuntimeService,
  botId: string,
  scope: BotActiveWorkScope,
  turn: BotActiveWorkTurn = {}
): Promise<BotActiveWorkSection> {
  const reader = readers.get(runtime) ?? createBotActiveWorkReader()
  readers.set(runtime, reader)
  const people = botItemListScope(scope.items)
  const bot = runtime.bots?.list().find((entry) => entry.id === botId)
  const staleDays = botItemStaleDays(bot?.itemsStale)
  const turnKey = `${turn.agent ?? ''}\n${turn.cliCommand ?? ''}`
  return reader(`${botId}\n${scopeKey(scope)}\n${staleDays ?? 'never'}\n${turnKey}`, {
    revision: () => (scope.owner ? runtime.botItems.activeWorkRevision : 0),
    items: (status, limit, cursor, options) =>
      runtime.botItems.store().list({
        botId,
        statuses: [status],
        ...(status === 'working' ? { withStatusEvents: true } : {}),
        // The first page carries comment references, and the oldest asks are shown first.
        ...(scope.owner && status === 'needs_you'
          ? { order: 'asc', unsnoozedAt: options?.unsnoozedAt, skipCounts: true }
          : {}),
        ...(scope.owner && status !== 'planned' && !cursor
          ? { recentCommentItems: BOT_ACTIVE_WORK.rows }
          : {}),
        ...people,
        limit,
        ...(cursor ? { cursor } : {}),
        ...(options?.order ? { order: options.order } : {}),
        ...(options?.activeAtMost !== undefined ? { activeAtMost: options.activeAtMost } : {}),
        ...(options?.skipCounts ? { skipCounts: true } : {})
      }),
    views: (items) => runtime.botItems.views(items),
    workers: async () => (scope.workers ? runtime.botWork.listActive(botId) : []),
    staleDays,
    turn
  })
}
