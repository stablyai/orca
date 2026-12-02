import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { unrefTimer } from '../../../shared/timers/unref-timer'
import type {
  JournalFindRow,
  JournalSqlFindReads
} from '../agent-session-journal/journal-find-reads'

type TextBatch = Promise<Map<string, string>>
type RevisionReads = {
  controller: AbortController
  holds: number
  rows?: Promise<JournalFindRow[] | undefined>
  texts: Map<string, TextBatch>
}

type QueryCounts = {
  byRow: BoundedMap<string, number>
  complete?: {
    epoch: string
    key: string
    rows: readonly JournalFindRow[]
    counts: Uint32Array
  }
}

type FindCache = {
  epoch?: string
  texts: BoundedMap<string, string>
  counts: BoundedMap<string, QueryCounts>
  snapshot?: { key: string; rows: JournalFindRow[] }
  reading: Map<string, RevisionReads>
  holds: number
  idle?: ReturnType<typeof setTimeout>
}

const IDLE_MS = 60_000
const caches = new Map<string, FindCache>()

export function holdFindCache(sessionId: string): { cache: FindCache; release: () => void } {
  let cache = caches.get(sessionId)
  if (!cache) {
    cache = {
      texts: new BoundedMap({
        maxEntries: 100_000,
        maxBytes: 32 * 2 ** 20,
        sizeOf: (text, key) => 2 * (text.length + key.length)
      }),
      counts: new BoundedMap({ maxEntries: 4 }),
      reading: new Map(),
      holds: 0
    }
    caches.set(sessionId, cache)
  }
  const held = cache
  clearTimeout(held.idle)
  held.holds++
  return {
    cache: held,
    release: () => {
      if (--held.holds === 0) {
        held.idle = setTimeout(() => caches.delete(sessionId), IDLE_MS)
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

export const findRowKey = (epoch: string, row: JournalFindRow): string =>
  JSON.stringify([epoch, row.itemId, row.revision])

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
  readTexts: (chunk: FindChunkRow[]) => Promise<Map<string, string>>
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
          readTexts: (chunk) => readChunkTexts(reads, cache, reading, epoch, chunk, signal),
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
  signal?: AbortSignal
): Promise<Map<string, string>> {
  const texts = new Map<string, string>()
  const batches = new Set<TextBatch>()
  const missing: FindChunkRow[] = []
  for (const entry of chunk) {
    const text = cache.texts.get(entry.key)
    const pending = reading.texts.get(entry.key)
    if (text !== undefined) {
      texts.set(entry.key, text)
    } else if (pending) {
      batches.add(pending)
    } else {
      missing.push(entry)
    }
  }
  if (missing.length > 0) {
    const batch = loadChunkTexts(reads, cache, reading, epoch, missing)
    for (const { key } of missing) {
      reading.texts.set(key, batch)
    }
    batches.add(batch)
  }
  for (const batch of await waitForPromiseWithSignal(Promise.all(batches), signal)) {
    for (const [key, text] of batch) {
      texts.set(key, text)
    }
  }
  return texts
}

async function loadChunkTexts(
  reads: JournalSqlFindReads,
  cache: FindCache,
  reading: RevisionReads,
  epoch: string,
  missing: FindChunkRow[]
): TextBatch {
  const { signal } = reading.controller
  try {
    const result = await reads.findTexts(
      missing.map(({ row }) => row.itemId),
      signal
    )
    signal.throwIfAborted()
    const texts = new Map<string, string>()
    if (result.epoch === epoch) {
      const byId = new Map(result.texts.map((text) => [text.itemId, text]))
      for (const { key, row } of missing) {
        const found = byId.get(row.itemId)
        if (found?.revision === row.revision) {
          cache.texts.set(key, found.text)
          texts.set(key, found.text)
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
