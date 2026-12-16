import { translate } from '@/i18n/i18n'
import { isBotItemUnseen, sortBotItemRows } from '../../../../../shared/bots/bot-item-groups'
import {
  botItemCursorPlace,
  botItemReaches,
  compareBotItemPlaces,
  type BotItemPlace
} from '../../../../../shared/bots/bot-item-merge'
import type { BotItemsListRead } from '../../../../../shared/bots/bot-item-schema'
import type { BotItem } from '../../../../../shared/bots/bot-items'

export class ClosedPageCancelled extends Error {}

export type BotItemsClosedPage = {
  items: readonly BotItem[]
  more: boolean
  /** Full member result before projecting the newly loaded Closed rows. */
  read?: BotItemsListRead
}
export type ClosedSource = {
  key: string
  memberKey: string
  read: BotItemsListRead | null
  seenEventId: string
  landed: boolean
  retry?: () => void
}
export type ClosedReader = {
  live?: () => boolean
  snapshot: () => BotItemsListRead | null
  readMore: () => Promise<BotItemsListRead | null>
}

export const NO_CLOSED_READER: ClosedReader = {
  snapshot: () => null,
  readMore: () => Promise.reject(new ClosedPageCancelled())
}

export function createScopedClosedReader(
  live: () => boolean,
  snapshot: ClosedReader['snapshot'],
  enqueue: (resolve: (value: BotItemsListRead | null) => void) => void
): ClosedReader {
  return {
    live,
    snapshot: () => (live() ? snapshot() : null),
    readMore: async () => {
      if (!live()) {
        throw new ClosedPageCancelled()
      }
      const value = await new Promise<BotItemsListRead | null>(enqueue)
      if (!live()) {
        throw new ClosedPageCancelled()
      }
      return value
    }
  }
}

const isClosed = (item: BotItem): boolean => item.status === 'done' || item.status === 'canceled'

function advances(from: BotItemsListRead, to: BotItemsListRead): boolean {
  const cursor = from.nextClosedCursor
  const next = to.nextClosedCursor
  if (!cursor || cursor === next) {
    return false
  }
  const start = botItemCursorPlace(cursor)
  const end = botItemCursorPlace(next)
  return !next || Boolean(start && end && compareBotItemPlaces(start, end) > 0)
}

export type ClosedOpening = {
  sources: ReadonlyMap<
    string,
    {
      memberKey: string
      end: BotItemPlace | null
      contributes: boolean
      seenEventId: string
    }
  >
  waiting: ReadonlySet<string>
  now: number
}

export function closedOpening(
  sources: readonly ClosedSource[],
  waiting: ReadonlySet<string>,
  now: number
): ClosedOpening {
  return {
    sources: new Map(
      sources.map(({ key, memberKey, read, seenEventId }) => [
        key,
        {
          memberKey,
          end: botItemCursorPlace(read?.nextClosedCursor),
          contributes: Boolean(
            read?.nextClosedCursor ||
            read?.items.some((item) => isClosed(item) && waiting.has(item.uid))
          ),
          seenEventId
        }
      ])
    ),
    waiting,
    now
  }
}

/** A missing report still owns its cutoff until its member actually leaves. */
export function missingClosedReads(
  opening: ClosedOpening,
  sources: readonly ClosedSource[],
  members?: ReadonlySet<string>
): (ClosedSource | undefined)[] {
  const current = new Map(sources.map((source) => [source.key, source]))
  const missing: (ClosedSource | undefined)[] = []
  for (const [key, { memberKey }] of opening.sources) {
    if (members && !members.has(memberKey)) {
      continue
    }
    const source = current.get(key)
    if (!source?.read || !source.landed) {
      missing.push(source)
    }
  }
  return missing
}

/** One Next may span several pages before the first unknown row, especially after cache compaction. */
export class ClosedStep {
  readonly pages = new Map<string, BotItemsListRead>()
  private readonly stalls = new Map<string, number>()
  private readonly departed = new Set<string>()
  private readonly eligible = new WeakMap<BotItem, string>()

  constructor(
    private readonly opening: ClosedOpening,
    sources: readonly ClosedSource[]
  ) {
    for (const { key, read } of sources) {
      if (read && this.includes(key)) {
        this.pages.set(key, read)
        this.include(key, read.items)
      }
    }
  }

  includes(key: string): boolean {
    return !!this.opening.sources.get(key)?.contributes && !this.departed.has(key)
  }

  remove(key: string): void {
    this.departed.add(key)
    this.pages.delete(key)
    this.stalls.delete(key)
  }

  exhausted(key: string): boolean {
    return (this.stalls.get(key) ?? 0) >= 2
  }

  get cutoffKeys(): ReadonlySet<string> {
    let cutoff: BotItemPlace | null = null
    const keys = new Set<string>()
    for (const [key, read] of this.pages) {
      if (!read.nextClosedCursor) {
        continue
      }
      const end = botItemCursorPlace(read.nextClosedCursor) ?? { at: Infinity, number: Infinity }
      const order = cutoff ? compareBotItemPlaces(end, cutoff) : 1
      if (order > 0) {
        cutoff = end
        keys.clear()
      }
      if (order >= 0) {
        keys.add(key)
      }
    }
    return keys
  }

  get blocked(): boolean {
    return [...this.cutoffKeys].some((key) => this.exhausted(key))
  }

  record(key: string, before: BotItemsListRead, after: BotItemsListRead): void {
    if (!this.includes(key)) {
      return
    }
    if (!after.nextClosedCursor || advances(before, after)) {
      this.stalls.delete(key)
    } else {
      this.stalls.set(key, (this.stalls.get(key) ?? 0) + 1)
    }
    // Progress follows the raw read even when a refresh lost depth. The opening boundary stays fixed.
    this.pages.set(key, after)
    this.include(key, after.items)
  }

  // A concurrent refresh can replace a finished page without another paging attempt.
  refresh(key: string, read: BotItemsListRead): void {
    if (this.pages.get(key)?.nextClosedCursor !== read.nextClosedCursor) {
      this.stalls.delete(key)
    }
    this.pages.set(key, read)
  }

  ordered(items: readonly BotItem[]): BotItem[] {
    const unseen = new Set<string>()
    const rows = items.filter((item) => {
      const seenEventId = this.eligible.get(item)
      if (seenEventId === undefined) {
        return false
      }
      if (isBotItemUnseen(item, seenEventId)) {
        unseen.add(item.uid)
      }
      return true
    })
    return sortBotItemRows(rows, this.opening.now, unseen)
  }

  include(key: string, items: readonly BotItem[]): void {
    const source = this.opening.sources.get(key)
    if (!source) {
      return
    }
    for (const item of items) {
      if (
        isClosed(item) &&
        (this.opening.waiting.has(item.uid) || (source.end && !botItemReaches(item, source.end)))
      ) {
        this.eligible.set(item, source.seenEventId)
      }
    }
  }
}

export function createClosedPages(reader: ClosedReader) {
  let mounted = false
  const live = () => mounted && (reader.live?.() ?? true)
  let pending: Promise<BotItemsListRead> | undefined

  const request = async (): Promise<BotItemsListRead> => {
    try {
      const after = await reader.readMore().catch((error: unknown) => {
        throw live() ? error : new ClosedPageCancelled()
      })
      if (!live()) {
        throw new ClosedPageCancelled()
      }
      if (!after) {
        throw new Error(
          translate('bots.items.readMoreClosedFailed', 'Reading more Closed items failed')
        )
      }
      return after
    } finally {
      pending = undefined
    }
  }

  // Immutable source reads are revisions. A lagging group may still need the latest one.
  const available = (before: BotItemsListRead) => {
    if (pending) {
      return pending
    }
    const latest = reader.snapshot()
    return latest && latest !== before && advances(before, latest) ? Promise.resolve(latest) : null
  }

  return {
    mount: () => {
      mounted = true
      return () => {
        mounted = false
      }
    },
    live,
    snapshot: reader.snapshot,
    view: ({ key, read }: Pick<ClosedSource, 'key' | 'read'>) => {
      const project = async (
        raw: Promise<BotItemsListRead>,
        step?: ClosedStep,
        previous = read
      ): Promise<BotItemsClosedPage> => {
        const after = await raw
        if (!live() || !read || !previous) {
          throw new ClosedPageCancelled()
        }
        step?.record(key, previous, after)
        const before = new Set(read.items.map((item) => item.uid))
        const end = botItemCursorPlace(read.nextClosedCursor)
        const items = after.items.filter(
          (item) => isClosed(item) && !before.has(item.uid) && (!end || !botItemReaches(item, end))
        )
        return { items, more: Boolean(after.nextClosedCursor), read: after }
      }
      return {
        pendingClosed: () => {
          const raw = live() && read && available(read)
          return raw ? [project(raw)] : []
        },
        loadMore: (step?: ClosedStep) => {
          if (!live() || !read || (step && !step.includes(key))) {
            return Promise.reject(new ClosedPageCancelled())
          }
          const before = step?.pages.get(key) ?? read
          const raw =
            before.nextClosedCursor && !step?.exhausted(key)
              ? available(before)
              : Promise.resolve(before)
          if (raw) {
            return project(raw, step, before)
          }
          const previous = reader.snapshot() ?? before
          pending = request()
          return project(pending, step, previous)
        }
      }
    }
  }
}
