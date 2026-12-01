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
      // A few recent queries' per-row counts: typing back and forth stays cached.
      counts: new BoundedMap({ maxEntries: 4 }),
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

/** Text scanned on main between yields, so one long chat never holds the event loop. */
const YIELD_CHARS = 2 * 2 ** 20

/** Counts per row, a chunk at a time; only rows not yet parsed this Find session reach the reader. */
async function countRows(
  reads: Reads,
  cache: FindCache,
  query: string,
  rows: readonly JournalFindRow[],
  until: (count: number) => boolean,
  signal?: AbortSignal
): Promise<number[]> {
  const folded = query.toLocaleLowerCase()
  let counts = cache.counts.get(folded)
  if (!counts) {
    counts = new Map()
    cache.counts.set(folded, counts)
  }
  const found: number[] = []
  let scanned = 0
  for (let at = 0; at < rows.length; at += JOURNAL_FIND_TEXTS_PAGE) {
    signal?.throwIfAborted()
    const chunk = rows.slice(at, at + JOURNAL_FIND_TEXTS_PAGE)
    // Counted from this read's own texts: the cache may not keep them all.
    const read = new Map<string, string>()
    const missing = chunk.filter((row) => !counts.has(rowKey(row)) && !cache.texts.has(rowKey(row)))
    if (missing.length > 0) {
      for (const { itemId, text } of (
        await reads.findTexts(
          missing.map((row) => row.itemId),
          signal
        )
      ).texts) {
        read.set(itemId, text)
      }
    }
    for (const row of chunk) {
      const key = rowKey(row)
      let count = counts.get(key)
      if (count === undefined) {
        const text = read.get(row.itemId) ?? cache.texts.get(key) ?? ''
        if (read.has(row.itemId)) {
          cache.texts.set(key, text)
        }
        scanned += text.length
        count = countNativeChatFindMatches(text, folded)
        counts.set(key, count)
      }
      found.push(count)
      if (until(count)) {
        return found
      }
      if (scanned >= YIELD_CHARS) {
        scanned = 0
        await yieldToMain()
        signal?.throwIfAborted()
      }
    }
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
      const hit = order[counts.length - 1]
      const match =
        hit && counts.at(-1)! > 0
          ? { itemId: hit.itemId, sequence: hit.sequence, occurrence: 0, index: -1 }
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
    const { range, index } = input
    const covered: NativeChatFindEntry[] = []
    let before = 0
    rows.forEach((row, at) => {
      if (range && row.sequence < range.from) {
        before += counts[at]
      } else if (range && row.sequence <= range.to) {
        covered.push({
          itemId: row.itemId,
          sequence: row.sequence,
          count: counts[at],
          startIndex: starts[at]
        })
      }
    })
    let hitRow = -1
    if (index !== undefined) {
      hitRow =
        index < total ? starts.findLastIndex((start, at) => start <= index && counts[at] > 0) : -1
    } else if (total > 0) {
      const start = firstFrom(rows, input.anchor)
      const after = counts.findIndex((count, at) => at >= start && count > 0)
      hitRow = after === -1 ? counts.findIndex((count) => count > 0) : after
    }
    const occurrence = hitRow === -1 ? 0 : (index ?? starts[hitRow]) - starts[hitRow]
    const match =
      hitRow === -1
        ? null
        : {
            itemId: rows[hitRow].itemId,
            sequence: rows[hitRow].sequence,
            occurrence,
            index: starts[hitRow] + occurrence
          }
    return { totalMatches: total, complete: true, match, before, covered }
  } finally {
    release()
  }
}
