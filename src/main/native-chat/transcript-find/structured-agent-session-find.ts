import { setImmediate } from 'node:timers/promises'
import { buildLocaleLowercaseIndex } from '../../../shared/locale-lowercase-index'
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
const MAX_COMPLETE_COUNT_ROWS = 2 ** 18

function compareRowPosition(a: JournalFindRow, b: JournalFindRow): number {
  return a.sequence - b.sequence || a.sequenceIndex - b.sequenceIndex || a.ordinal - b.ordinal
}

async function countRows(
  cache: ReturnType<typeof holdFindCache>['cache'],
  opened: Awaited<ReturnType<typeof openFindRows>>,
  query: string,
  rows: readonly JournalFindRow[],
  firstOnly: boolean,
  signal?: AbortSignal
): Promise<number[] | Uint32Array> {
  signal?.throwIfAborted()
  const folded = buildLocaleLowercaseIndex(query, false).text
  if (!folded || folded.includes(NATIVE_CHAT_FIND_SEGMENT_BREAK)) {
    return rows.map(() => 0)
  }
  const counts = findCounts(cache, folded)
  let completeKey =
    !firstOnly && rows.length <= MAX_COMPLETE_COUNT_ROWS ? opened.snapshotKey : undefined
  if (completeKey !== undefined && counts.complete?.key === completeKey) {
    return counts.complete.counts
  }
  // Reuse the prior complete count vector across revisions in the same epoch so long chats never thrash byRow.
  const prev = counts.complete?.epoch === opened.epoch ? counts.complete : undefined
  let prevAt = 0
  let lastRow: JournalFindRow | undefined
  const found: number[] = []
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
      const key = findRowKey(opened.epoch, row)
      return { row, key, cached: counts.byRow.get(key) }
    })
    const missing = chunk.filter(({ cached }) => cached === undefined)
    const texts = missing.length > 0 ? await opened.readTexts(missing) : undefined
    for (const { key, cached } of chunk) {
      let count = cached ?? 0
      const text = cached === undefined ? texts?.get(key) : undefined
      if (text !== undefined) {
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
      } else if (cached === undefined) {
        completeKey = undefined
      }
      found.push(count)
      if (firstOnly && count > 0) {
        return found
      }
    }
  }
  if (completeKey !== undefined) {
    counts.complete = {
      epoch: opened.epoch,
      key: completeKey,
      rows,
      counts: Uint32Array.from(found)
    }
  }
  return found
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
      const counts = await countRows(cache, opened, input.query, order, true, signal)
      const hit = order[counts.length - 1]
      const match =
        hit && counts.at(-1)! > 0
          ? { itemId: hit.itemId, sequence: hit.sequence, occurrence: 0, index: -1 }
          : null
      return { totalMatches: 0, complete: false, match, before: 0, covered: [] }
    }
    const counts = await countRows(cache, opened, input.query, rows, false, signal)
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
