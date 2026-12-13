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
} from '../agent-session-journal/journal-find-reads'
import {
  findCounts,
  findRowKey,
  holdFindCache,
  openFindRows
} from './structured-agent-session-find-cache'

const YIELD_CHARS = 2 ** 20
const MAX_CACHED_COUNT_ROWS = 2 ** 18
const UNKNOWN_COUNT = -1

function compareRowPosition(a: JournalFindRow, b: JournalFindRow): number {
  return a.sequence - b.sequence || a.sequenceIndex - b.sequenceIndex || a.ordinal - b.ordinal
}

async function countRows(
  cache: ReturnType<typeof holdFindCache>['cache'],
  opened: Awaited<ReturnType<typeof openFindRows>>,
  { query, foldSearchVariants, showMailJson }: NativeChatFindInput,
  rows: readonly JournalFindRow[],
  firstOnly: boolean,
  signal?: AbortSignal
): Promise<{ counts: number[] | Int32Array; complete: boolean }> {
  signal?.throwIfAborted()
  const options = {
    foldSearchVariants: foldSearchVariants === true,
    showMailJson: showMailJson === true
  }
  const folded = findFoldedText(query, options.foldSearchVariants)
  if (!folded || folded.includes(NATIVE_CHAT_FIND_SEGMENT_BREAK)) {
    return { counts: rows.map(() => 0), complete: true }
  }
  const counts = findCounts(cache, JSON.stringify([folded, options]))
  const snapshotKey =
    !firstOnly && rows.length <= MAX_CACHED_COUNT_ROWS ? opened.snapshotKey : undefined
  if (snapshotKey !== undefined && counts.snapshot?.key === snapshotKey) {
    return { counts: counts.snapshot.counts, complete: counts.snapshot.complete }
  }
  // Reuse known counts across revisions even if one unchanged row exceeded the reader budget.
  const prev = counts.snapshot?.epoch === opened.epoch ? counts.snapshot : undefined
  let prevAt = 0
  let lastRow: JournalFindRow | undefined
  const found: number[] = []
  let complete = true
  let stable = true
  let scanned = 0
  for (let at = 0; at < rows.length; at += JOURNAL_FIND_TEXTS_PAGE) {
    signal?.throwIfAborted()
    const chunk = rows.slice(at, at + JOURNAL_FIND_TEXTS_PAGE).map((row) => {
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
      const key = findRowKey(opened.epoch, row, options)
      return { row, key, cached: counts.byRow.get(key) }
    })
    const missing = chunk.filter(({ cached }) => cached === undefined)
    let missingAt = 0
    let texts: Awaited<ReturnType<typeof opened.readTexts>> | undefined
    for (const { key, cached } of chunk) {
      if (cached === undefined && !texts?.has(key)) {
        texts = undefined
        texts = await opened.readTexts(missing.slice(missingAt), folded, options)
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
      found.push(count)
      if (firstOnly && count > 0) {
        return { counts: found, complete: false }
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
  const at = anchor === undefined ? 0 : rows.findIndex((row) => row.sequence >= anchor)
  return at === -1 ? 0 : at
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
    const { rows } = opened
    if (input.firstOnly) {
      // The anchor's rows first, then the top: the reader sees a hit before the whole chat is counted.
      const start = firstFrom(rows, input.anchor)
      const order = [...rows.slice(start), ...rows.slice(0, start)]
      const { counts } = await countRows(cache, opened, input, order, true, signal)
      const hit = order[counts.length - 1]
      const match =
        hit && counts.at(-1)! > 0
          ? { itemId: hit.itemId, sequence: hit.sequence, occurrence: 0, index: -1 }
          : null
      return { totalMatches: 0, complete: false, match, before: 0, covered: [] }
    }
    const { counts, complete } = await countRows(cache, opened, input, rows, false, signal)
    // Older renderers accept a successful full reply as exhaustive.
    if (!complete) {
      throw new Error('Could not search the entire chat history')
    }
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
    opened?.release()
    release()
  }
}
