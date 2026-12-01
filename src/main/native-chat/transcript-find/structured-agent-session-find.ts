import { BoundedMap } from '../../../shared/collections/bounded-map'
import { unrefTimer } from '../../../shared/timers/unref-timer'
import { countNativeChatFindMatches } from '../../../shared/native-chat/find/native-chat-find-match-count'
import type {
  NativeChatFindEntry,
  NativeChatFindInput,
  NativeChatFindResult
} from '../../../shared/native-chat/find/native-chat-session-find'
import {
  JOURNAL_FIND_TEXTS_PAGE,
  type JournalFindRow
} from '../agent-session-journal/journal-find-reads'
import type { JournalSqlReads } from '../agent-session-journal/journal-sql-reads'

type Reads = Pick<JournalSqlReads, 'findRows' | 'findTexts'>
/** Set-only: a row's text at a revision never changes, so nothing is mutated in place. */
type FindCache = {
  texts: BoundedMap<string, string>
  counts: BoundedMap<string, Map<string, number>>
  holds: number
  idle?: ReturnType<typeof setTimeout>
}

const IDLE_MS = 60_000
const caches = new Map<string, FindCache>()

// Kept only while Find asks: dropped a minute after its last request, so a closed Find holds nothing.
function hold(sessionId: string): { cache: FindCache; release: () => void } {
  let cache = caches.get(sessionId)
  if (!cache) {
    cache = {
      texts: new BoundedMap({
        maxEntries: 100_000,
        maxBytes: 32 * 2 ** 20,
        sizeOf: (text, key) => 2 * (text.length + key.length)
      }),
      counts: new BoundedMap({ maxEntries: 8 }),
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
        held.idle = setTimeout(
          () => caches.get(sessionId) === held && caches.delete(sessionId),
          IDLE_MS
        )
        unrefTimer(held.idle)
      }
    }
  }
}

const rowKey = (row: Pick<JournalFindRow, 'itemId' | 'revision'>): string =>
  `${row.itemId}:${row.revision}`
const yieldToMain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

async function readRows(reads: Reads, signal?: AbortSignal): Promise<JournalFindRow[]> {
  const rows: JournalFindRow[] = []
  for (;;) {
    signal?.throwIfAborted()
    const page = await reads.findRows(rows.at(-1) ?? null, signal)
    rows.push(...page.rows)
    if (page.done) {
      return rows
    }
  }
}

/** Counts per row, a chunk at a time; only rows not yet parsed this Find session reach the reader. */
async function countRows(
  reads: Reads,
  cache: FindCache,
  query: string,
  rows: readonly JournalFindRow[],
  until: (count: number) => boolean,
  signal?: AbortSignal
): Promise<number[]> {
  let counts = cache.counts.get(query)
  if (!counts) {
    counts = new Map()
    cache.counts.set(query, counts)
  }
  const found: number[] = []
  for (let at = 0; at < rows.length; at += JOURNAL_FIND_TEXTS_PAGE) {
    signal?.throwIfAborted()
    const chunk = rows.slice(at, at + JOURNAL_FIND_TEXTS_PAGE)
    const missing = chunk.filter((row) => !counts.has(rowKey(row)) && !cache.texts.has(rowKey(row)))
    if (missing.length > 0) {
      const read = await reads.findTexts(
        missing.map((row) => row.itemId),
        signal
      )
      for (const { itemId, revision, text } of read.texts) {
        cache.texts.set(rowKey({ itemId, revision }), text)
      }
    }
    for (const row of chunk) {
      const key = rowKey(row)
      let count = counts.get(key)
      if (count === undefined) {
        count = countNativeChatFindMatches(cache.texts.get(key) ?? '', query)
        counts.set(key, count)
      }
      found.push(count)
      if (until(count)) {
        return found
      }
    }
    await yieldToMain()
  }
  return found
}

function firstFrom(rows: readonly JournalFindRow[], anchor: number | undefined): number {
  const at = anchor === undefined ? 0 : rows.findIndex((row) => row.sequence >= anchor)
  return at === -1 ? 0 : at
}

export async function findInStructuredAgentSession(
  reads: Reads,
  sessionId: string,
  input: NativeChatFindInput,
  signal?: AbortSignal
): Promise<NativeChatFindResult> {
  const { cache, release } = hold(sessionId)
  try {
    const rows = await readRows(reads, signal)
    if (input.firstOnly) {
      // The anchor's rows first, then the top: the reader sees a hit before the whole chat is counted.
      const start = firstFrom(rows, input.anchor)
      const order = [...rows.slice(start), ...rows.slice(0, start)]
      const counts = await countRows(reads, cache, input.query, order, (count) => count > 0, signal)
      const hit = counts.length - 1
      const match =
        counts[hit] > 0
          ? { itemId: order[hit].itemId, sequence: order[hit].sequence, occurrence: 0, index: -1 }
          : null
      return { totalMatches: 0, complete: false, match, before: 0, covered: [] }
    }
    const counts = await countRows(reads, cache, input.query, rows, () => false, signal)
    const starts: number[] = []
    let total = 0
    for (const count of counts) {
      starts.push(total)
      total += count
    }
    const range = input.range
    const covered: NativeChatFindEntry[] = []
    let before = total
    rows.forEach((row, at) => {
      if (range && row.sequence >= range.from && row.sequence <= range.to) {
        before = Math.min(before, starts[at])
        covered.push({
          itemId: row.itemId,
          sequence: row.sequence,
          count: counts[at],
          startIndex: starts[at]
        })
      } else if (range && row.sequence < range.from) {
        before = starts[at] + counts[at]
      }
    })
    let hitRow = -1
    if (input.index !== undefined && input.index < total) {
      hitRow = starts.findLastIndex((start, at) => start <= input.index! && counts[at] > 0)
    } else if (total > 0) {
      const start = firstFrom(rows, input.anchor)
      const after = counts.findIndex((count, at) => at >= start && count > 0)
      hitRow = after === -1 ? counts.findIndex((count) => count > 0) : after
    }
    const occurrence =
      hitRow === -1 ? 0 : Math.max(0, (input.index ?? starts[hitRow]) - starts[hitRow])
    const match =
      hitRow === -1
        ? null
        : {
            itemId: rows[hitRow].itemId,
            sequence: rows[hitRow].sequence,
            occurrence,
            index: starts[hitRow] + occurrence
          }
    return { totalMatches: total, complete: true, match, before: range ? before : 0, covered }
  } finally {
    release()
  }
}
