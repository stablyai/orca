import { translate } from '@/i18n/i18n'
import { botItemCursorPlace, botItemReaches } from '../../../../../shared/bots/bot-item-merge'
import type { BotItemsListRead } from '../../../../../shared/bots/bot-item-schema'
import type { BotItem } from '../../../../../shared/bots/bot-items'

export class ClosedPageCancelled extends Error {}

export type BotItemsClosedPage = { items: readonly BotItem[]; more: boolean }
export type ClosedSource = { key: string; read: BotItemsListRead | null }
export type ClosedReader = {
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
  return (
    !next ||
    Boolean(
      start && end && (start.at > end.at || (start.at === end.at && start.number > end.number))
    )
  )
}

export type ClosedOpening = {
  ends: ReadonlyMap<string, ReturnType<typeof botItemCursorPlace>>
  waiting: ReadonlySet<string>
}

/** One Next may span several pages before the first unknown row, especially after cache compaction. */
export class ClosedStep {
  readonly eligible: Set<string>
  readonly pages = new Map<string, BotItemsListRead>()
  advanced = false

  constructor(
    private readonly opening: ClosedOpening,
    sources: readonly ClosedSource[]
  ) {
    this.eligible = new Set(opening.waiting)
    for (const { key, read } of sources) {
      if (read) {
        this.include(key, read)
      }
    }
  }

  includes(key: string): boolean {
    return this.opening.ends.has(key)
  }

  record(key: string, before: BotItemsListRead, after: BotItemsListRead): void {
    if (advances(this.pages.get(key) ?? before, after)) {
      this.advanced = true
      this.pages.set(key, after)
    }
    this.include(key, after)
  }

  private include(key: string, read: BotItemsListRead): void {
    const end = this.opening.ends.get(key)
    if (end) {
      for (const item of read.items) {
        if (isClosed(item) && !botItemReaches(item, end)) {
          this.eligible.add(item.uid)
        }
      }
    }
  }
}

export function createClosedPages(reader: ClosedReader) {
  let live = false
  let pending: Promise<BotItemsListRead> | undefined

  const request = async (): Promise<BotItemsListRead> => {
    try {
      const after = await reader.readMore()
      if (!live) {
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
      live = true
      return () => {
        live = false
      }
    },
    view: ({ key, read }: ClosedSource) => {
      const project = async (
        raw: Promise<BotItemsListRead>,
        step?: ClosedStep
      ): Promise<BotItemsClosedPage> => {
        const after = await raw
        if (!live || !read) {
          throw new ClosedPageCancelled()
        }
        step?.record(key, read, after)
        const before = new Set(read.items.map((item) => item.uid))
        const end = botItemCursorPlace(read.nextClosedCursor)
        const items = after.items.filter(
          (item) =>
            isClosed(item) &&
            !before.has(item.uid) &&
            (!end || !botItemReaches(item, end)) &&
            (!step || step.eligible.has(item.uid))
        )
        return { items, more: Boolean(after.nextClosedCursor) }
      }
      return {
        pendingClosed: () => {
          const raw = live && read && available(read)
          return raw ? [project(raw)] : []
        },
        loadMore: (step?: ClosedStep) => {
          if (!live || !read || (step && !step.includes(key))) {
            return Promise.reject(new ClosedPageCancelled())
          }
          const before = step?.pages.get(key) ?? read
          const raw = before.nextClosedCursor
            ? (available(before) ?? (pending = request()))
            : Promise.resolve(before)
          return project(raw, step)
        }
      }
    }
  }
}
