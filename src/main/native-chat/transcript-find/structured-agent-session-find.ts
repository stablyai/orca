import { setImmediate } from 'node:timers/promises'
import { findFoldedText } from '../../../shared/locale-lowercase-index'
import {
  NATIVE_CHAT_FIND_SEGMENT_BREAK,
  scanNativeChatFindMatches
} from '../../../shared/native-chat/find/native-chat-find-match-count'
import type {
  NativeChatFindEntry,
  NativeChatFindInput,
  NativeChatFindResult
} from '../../../shared/native-chat/find/native-chat-session-find'
import {
  JOURNAL_FIND_TEXTS_PAGE,
  type JournalFindRow,
  type JournalSqlFindReads
} from '../agent-session-journal/find/journal-find-reads'
import {
  findCounts,
  findRowKey,
  holdFindCache,
  openFindRows
} from './structured-agent-session-find-cache'

const YIELD_CHARS = 2 ** 20
const MAX_CACHED_COUNT_ROWS = 2 ** 18
const UNKNOWN_COUNT = -1
const FOLLOWING_MESSAGES = 20

function compareRowPosition(a: JournalFindRow, b: JournalFindRow): number {
  return a.sequence - b.sequence || a.sequenceIndex - b.sequenceIndex || a.ordinal - b.ordinal
}

async function countRows(
  cache: ReturnType<typeof holdFindCache>['cache'],
  opened: Awaited<ReturnType<typeof openFindRows>>,
  { query, foldSearchVariants, firstOnly, anchor }: NativeChatFindInput,
  signal?: AbortSignal
): Promise<{ counts: number[] | Int32Array; complete: boolean; firstHit?: number }> {
  signal?.throwIfAborted()
  const rows = opened.rows
  const start = firstOnly ? firstFrom(rows, anchor) : 0
  const variants = foldSearchVariants ?? false
  const folded = findFoldedText(query, variants)
  if (!folded || folded.includes(NATIVE_CHAT_FIND_SEGMENT_BREAK)) {
    return { counts: firstOnly ? [] : rows.map(() => 0), complete: true }
  }
  const counts = findCounts(cache, JSON.stringify([folded, variants]))
  const snapshotKey =
    !firstOnly && rows.length <= MAX_CACHED_COUNT_ROWS ? opened.snapshotKey : undefined
  if (snapshotKey !== undefined && counts.snapshot?.key === snapshotKey) {
    return { counts: counts.snapshot.counts, complete: counts.snapshot.complete }
  }
  // Reuse known counts across revisions even if one unchanged row exceeded the reader budget.
  const prev = counts.snapshot?.epoch === opened.epoch ? counts.snapshot : undefined
  let prevAt = prev?.rows === rows ? start : 0
  let lastRow: JournalFindRow | undefined
  const found: number[] = []
  let complete = true
  let stable = true
  let scanned = 0
  for (let at = 0; at < rows.length; at += JOURNAL_FIND_TEXTS_PAGE) {
    signal?.throwIfAborted()
    // Wrap just the page crossing the end, preserving the same text batches from the anchor.
    const from = (start + at) % rows.length
    const end = from + Math.min(rows.length - at, JOURNAL_FIND_TEXTS_PAGE)
    const page = rows.slice(from, end)
    if (end > rows.length) {
      page.push(...rows.slice(0, end - rows.length))
    }
    const chunk = page.map((row) => {
      let cached: number | undefined
      if (prev) {
        if (lastRow && compareRowPosition(row, lastRow) < 0) {
          prevAt = 0
        }
        while (prevAt < prev.rows.length && compareRowPosition(prev.rows[prevAt], row) < 0) {
          prevAt++
        }
        const prior = prev.rows[prevAt]
        if (prior && prior.itemId === row.itemId && prior.revision === row.revision) {
          cached = prev.counts[prevAt]
        }
        lastRow = row
      }
      if (cached !== undefined) {
        return { row, key: '', cached }
      }
      const key = findRowKey(opened.epoch, row, variants)
      return { row, key, cached: counts.byRow.get(key) }
    })
    const missing = chunk.filter(({ cached }) => cached === undefined)
    let missingAt = 0
    let texts: Awaited<ReturnType<typeof opened.readTexts>> | undefined
    for (const { row, key, cached } of chunk) {
      if (cached === undefined && !texts?.has(key)) {
        texts = undefined
        texts = await opened.readTexts(missing.slice(missingAt), folded, variants)
      }
      let count = cached ?? 0
      const text = cached === undefined ? texts?.get(key) : undefined
      if (cached === undefined) {
        missingAt++
      }
      if (typeof text === 'string') {
        for (let from = 0; from <= text.length - folded.length;) {
          const span = Math.min(text.length - from, YIELD_CHARS - scanned)
          // Carry enough lookahead for a match that starts before this slice ends.
          const slice = text.slice(from, from + span + folded.length - 1)
          const scannedMatches = scanNativeChatFindMatches(slice, folded)
          count += scannedMatches.count
          from += Math.max(span, scannedMatches.end)
          scanned += span
          if (scanned >= YIELD_CHARS) {
            scanned = 0
            await setImmediate()
            signal?.throwIfAborted()
          }
        }
        counts.byRow.set(key, count)
      } else if (text) {
        count = text.count
        counts.byRow.set(key, count)
      } else if (cached === undefined) {
        count = UNKNOWN_COUNT
        if (text === null) {
          counts.byRow.set(key, count)
        } else {
          stable = false
        }
      }
      complete &&= count !== UNKNOWN_COUNT
      if (!firstOnly) {
        found.push(count)
      } else if (count > 0) {
        return {
          counts: found,
          complete: false,
          firstHit: (from + page.indexOf(row)) % rows.length
        }
      }
    }
  }
  if (stable && snapshotKey !== undefined) {
    counts.snapshot = {
      epoch: opened.epoch,
      key: snapshotKey,
      rows,
      counts: Int32Array.from(found),
      complete
    }
  }
  return { counts: found, complete }
}

function firstFrom(rows: readonly JournalFindRow[], anchor: number | undefined): number {
  if (anchor === undefined) {
    return 0
  }
  // Journal pages are ordered by sequence, sequence index and ordinal.
  let low = 0
  let high = rows.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (rows[mid].sequence < anchor) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return low === rows.length ? 0 : low
}

export async function findInStructuredAgentSession(
  reads: JournalSqlFindReads,
  sessionId: string,
  input: NativeChatFindInput,
  signal?: AbortSignal
): Promise<NativeChatFindResult> {
  const { cache, release } = holdFindCache(sessionId)
  let opened: Awaited<ReturnType<typeof openFindRows>> | undefined
  try {
    opened = await openFindRows(reads, cache, signal)
    const { rows, headSequence } = opened
    // A reply can arrive between reading the revision and paging through the rows.
    const head = Math.max(headSequence, rows.at(-1)?.sequence ?? 0)
    const position = (at: number) => {
      const { itemId, sequence } = rows[at]
      // Sequences can skip or repeat. A before cursor cannot advance past the head.
      const last = rows[Math.min(at + FOLLOWING_MESSAGES, rows.length - 1)]
      const contextBefore = last.sequence === head ? 'tail' : last.sequence + 1
      return { itemId, sequence, contextBefore } as const
    }
    const { counts, complete, firstHit } = await countRows(cache, opened, input, signal)
    if (input.firstOnly) {
      const match =
        firstHit !== undefined ? { ...position(firstHit), occurrence: 0, index: -1 } : null
      return { totalMatches: 0, complete: false, match, before: 0, covered: [] }
    }
    // Older renderers accept a successful full reply as exhaustive.
    if (!complete) {
      throw new Error('Could not search the entire chat history')
    }
    const { range, index } = input
    const covered: NativeChatFindEntry[] = []
    const start = index === undefined ? firstFrom(rows, input.anchor) : 0
    let total = 0
    let before = 0
    let hitRow = -1
    let hitStart = 0
    for (let at = 0; at < rows.length; at++) {
      const row = rows[at]
      const count = counts[at]
      if (range && row.sequence < range.from) {
        before += count
      } else if (range && row.sequence <= range.to) {
        const entry =
          count && at + 1 < rows.length
            ? position(at)
            : { itemId: row.itemId, sequence: row.sequence }
        covered.push({ ...entry, count, startIndex: total })
      }
      // Keep the first hit as a fallback until we reach one at or past the anchor.
      if (
        count > 0 &&
        (index === undefined
          ? hitRow === -1 || (hitRow < start && at >= start)
          : total <= index && index < total + count)
      ) {
        hitRow = at
        hitStart = total
      }
      total += count
    }
    const match =
      hitRow === -1
        ? null
        : {
            ...position(hitRow),
            occurrence: (index ?? hitStart) - hitStart,
            index: index ?? hitStart
          }
    return { totalMatches: total, complete: true, match, before, covered }
  } finally {
    opened?.release()
    release()
  }
}
