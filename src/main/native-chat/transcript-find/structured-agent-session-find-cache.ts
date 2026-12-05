import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { unrefTimer } from '../../../shared/timers/unref-timer'
import { scanNativeChatFindMatches } from '../../../shared/native-chat/find/native-chat-find-match-count'
import type {
  JournalFindRow,
  JournalSqlFindReads
} from '../agent-session-journal/journal-find-reads'

type FindText = string | null
/** `unsettled`: this search's count only, kept nowhere (JournalFindTextsResult). */
type FindTextPage = Map<
  string,
  FindText | { count: number; foldedQuery: string; unsettled?: true } | undefined
>
type TextBatch = Promise<FindTextPage>
type RevisionReads = {
  controller: AbortController
  holds: number
  rows?: Promise<JournalFindRow[] | undefined>
  texts: Map<string, TextBatch>
}

type QueryCounts = {
  byRow: BoundedMap<string, number>
  snapshot?: {
    epoch: string
    key: string
    rows: readonly JournalFindRow[]
    counts: Int32Array
    complete: boolean
  }
}

type FindCache = {
  sessionId: string
  epoch?: string
  texts: BoundedMap<string, FindText>
  counts: BoundedMap<string, QueryCounts>
  snapshot?: { key: string; rows: JournalFindRow[] }
  reading: Map<string, RevisionReads>
  holds: number
  idle?: ReturnType<typeof setTimeout>
}

const IDLE_MS = 60_000
const caches = new Map<string, FindCache>()
const recentTextCaches = new BoundedMap<string, FindCache['texts']>({
  maxEntries: 4,
  onEvict: (texts) => texts.clear()
})

export function holdFindCache(sessionId: string): { cache: FindCache; release: () => void } {
  let cache = caches.get(sessionId)
  if (!cache) {
    cache = {
      sessionId,
      texts: new BoundedMap({
        maxEntries: 100_000,
        maxBytes: 32 * 2 ** 20,
        sizeOf: (text, key) => 2 * ((text?.length ?? 0) + key.length)
      }),
      counts: new BoundedMap({ maxEntries: 4 }),
      reading: new Map(),
      holds: 0
    }
    caches.set(sessionId, cache)
  }
  const held = cache
  recentTextCaches.set(sessionId, held.texts)
  clearTimeout(held.idle)
  held.holds++
  return {
    cache: held,
    release: () => {
      if (--held.holds === 0) {
        held.idle = setTimeout(() => {
          recentTextCaches.delete(sessionId)
          caches.delete(sessionId)
        }, IDLE_MS)
        unrefTimer(held.idle)
      }
    }
  }
}

export function findCounts(cache: FindCache, query: string): QueryCounts {
  let counts = cache.counts.get(query)
  if (!counts) {
    counts = {
      byRow: new BoundedMap({
        maxEntries: 32_768,
        maxBytes: 2 * 2 ** 20,
        sizeOf: (_count, key) => 2 * key.length + 8
      })
    }
    cache.counts.set(query, counts)
  }
  return counts
}

export const findRowKey = (epoch: string, row: JournalFindRow, variants: boolean): string =>
  JSON.stringify([epoch, row.itemId, row.revision, variants])

async function readRows(
  reads: JournalSqlFindReads,
  cache: FindCache,
  revision: AgentJournalCursor,
  key: string,
  signal: AbortSignal
): Promise<JournalFindRow[] | undefined> {
  const rows: JournalFindRow[] = []
  let stable = true
  for (;;) {
    signal.throwIfAborted()
    const page = await reads.findRows(rows.at(-1) ?? null, signal)
    signal.throwIfAborted()
    if (page.revision.epoch !== revision.epoch) {
      return undefined
    }
    stable &&= page.revision.sequence === revision.sequence
    rows.push(...page.rows)
    if (page.done) {
      if (stable) {
        cache.snapshot = { key, rows }
      }
      return rows
    }
  }
}

type FindChunkRow = { key: string; row: JournalFindRow }
type FindRows = {
  epoch: string
  snapshotKey: string | undefined
  rows: JournalFindRow[]
  readTexts: (chunk: FindChunkRow[], foldedQuery: string, variants: boolean) => TextBatch
  release: () => void
}

export async function openFindRows(
  reads: JournalSqlFindReads,
  cache: FindCache,
  signal?: AbortSignal
): Promise<FindRows> {
  for (;;) {
    signal?.throwIfAborted()
    const { revision } = await reads.findRows(undefined, signal)
    signal?.throwIfAborted()
    const { epoch, sequence } = revision
    if (cache.epoch !== undefined && cache.epoch !== epoch) {
      cache.texts.clear()
      cache.counts.clear()
      cache.snapshot = undefined
    }
    cache.epoch = epoch
    const key = `${epoch}:${sequence}`
    const reading = cache.reading.get(key) ?? {
      controller: new AbortController(),
      holds: 0,
      texts: new Map<string, TextBatch>()
    }
    cache.reading.set(key, reading)
    reading.holds++
    const release = (): void => {
      if (--reading.holds === 0) {
        cache.reading.delete(key)
        reading.controller.abort()
      }
    }
    try {
      const rows =
        cache.snapshot?.key === key
          ? cache.snapshot.rows
          : await waitForPromiseWithSignal(
              (reading.rows ??= readRows(reads, cache, revision, key, reading.controller.signal)),
              signal
            )
      if (rows) {
        return {
          epoch,
          snapshotKey: cache.snapshot?.rows === rows ? key : undefined,
          rows,
          readTexts: (chunk, foldedQuery, variants) =>
            readChunkTexts(reads, cache, reading, epoch, chunk, foldedQuery, variants, signal),
          release
        }
      }
    } catch (error) {
      release()
      throw error
    }
    release()
  }
}

async function readChunkTexts(
  reads: JournalSqlFindReads,
  cache: FindCache,
  reading: RevisionReads,
  epoch: string,
  chunk: FindChunkRow[],
  foldedQuery: string,
  variants: boolean,
  signal?: AbortSignal
): TextBatch {
  signal?.throwIfAborted()
  const texts: FindTextPage = new Map()
  const missing: FindChunkRow[] = []
  for (const entry of chunk) {
    const text = cache.texts.get(entry.key)
    if (text !== undefined) {
      texts.set(entry.key, text)
    } else if (!reading.texts.has(entry.key)) {
      missing.push(entry)
    }
  }
  const first = chunk[0].key
  if (texts.has(first)) {
    return texts
  }
  let batch = reading.texts.get(first)
  if (!batch) {
    batch = loadChunkTexts(reads, cache, reading, epoch, missing, foldedQuery, variants)
    for (const { key } of missing) {
      reading.texts.set(key, batch)
    }
  }
  const page = await waitForPromiseWithSignal(batch, signal)
  for (const [key, text] of page) {
    if (typeof text !== 'object' || text === null || text.foldedQuery === foldedQuery) {
      texts.set(key, text)
    }
  }
  // Another page may have stopped before our row or counted it for another query.
  return texts.has(first)
    ? texts
    : readChunkTexts(reads, cache, reading, epoch, chunk, foldedQuery, variants, signal)
}

async function loadChunkTexts(
  reads: JournalSqlFindReads,
  cache: FindCache,
  reading: RevisionReads,
  epoch: string,
  missing: FindChunkRow[],
  foldedQuery: string,
  variants: boolean
): TextBatch {
  const { signal } = reading.controller
  try {
    const result = await reads.findTexts(
      missing.map(({ row }) => row.itemId),
      foldedQuery,
      variants,
      signal
    )
    signal.throwIfAborted()
    if (result.consumed <= 0 || result.consumed > missing.length) {
      throw new Error('Journal Find read did not advance')
    }
    const texts: FindTextPage = new Map()
    const byId = new Map(result.texts.map((text) => [text.itemId, text]))
    const cachePage =
      result.epoch === epoch &&
      cache.epoch === epoch &&
      recentTextCaches.get(cache.sessionId) === cache.texts
    for (const { key, row } of missing.slice(0, result.consumed)) {
      const found = result.epoch === epoch ? byId.get(row.itemId) : undefined
      if (found?.revision !== row.revision) {
        texts.set(key, undefined)
        continue
      }
      if (found.unsettled) {
        // Counted for this search only, never kept, so a later search reads the row again.
        const count =
          'text' in found ? scanNativeChatFindMatches(found.text, foldedQuery).count : found.count
        texts.set(key, count === null ? undefined : { count, foldedQuery, unsettled: true })
      } else if ('count' in found && found.count !== null) {
        texts.set(key, { count: found.count, foldedQuery })
      } else {
        const text = 'text' in found ? found.text : null
        texts.set(key, text)
        if (cachePage) {
          cache.texts.set(key, text)
        }
      }
    }
    return texts
  } finally {
    for (const { key } of missing) {
      reading.texts.delete(key)
    }
  }
}
