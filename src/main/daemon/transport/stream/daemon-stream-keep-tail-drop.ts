/** Thin the monitoring stream while retaining the complete daemon model for snapshot recovery. */
import { clampToSafeSplitIndex } from '../framing/daemon-stream-data-split'
import { recordDaemonStreamBacklogEvent } from './daemon-stream-backlog-probe'
import { createStreamQueueEntry, type PendingStreamDataBatch } from './daemon-stream-data-batch'
import type { DataGapEvent } from '../../protocol/daemon-stream-events'
import {
  accountDaemonStreamEntry,
  releaseDaemonStreamEntry
} from './daemon-stream-entry-accounting'

// Keep enough tail for a full TUI repaint; the 2x drop cap limits trimming churn.
const BACKGROUND_SESSION_KEEP_TAIL_CHARS = 512 * 1024
const BACKGROUND_SESSION_MIN_KEEP_TAIL_CHARS = 64 * 1024
// Share the tail budget across sessions to limit aggregate backlog, subject to each session's minimum.
const BACKGROUND_GLOBAL_KEEP_BUDGET_CHARS = 2 * 1024 * 1024

export function backgroundSessionKeepTailChars(droppableSessionsWithQueuedData: number): number {
  return Math.min(
    BACKGROUND_SESSION_KEEP_TAIL_CHARS,
    Math.max(
      BACKGROUND_SESSION_MIN_KEEP_TAIL_CHARS,
      Math.floor(BACKGROUND_GLOBAL_KEEP_BUDGET_CHARS / Math.max(1, droppableSessionsWithQueuedData))
    )
  )
}

export function backgroundSessionDropCapChars(droppableSessionsWithQueuedData: number): number {
  return backgroundSessionKeepTailChars(droppableSessionsWithQueuedData) * 2
}
// Bound query salvage across repeated drops; re-salvage prior entries to retain query order.
const DROPPED_QUERY_SALVAGE_MAX_CHARS = 4096

type TrimmedOutput = {
  droppedChars: number
  droppedSequenceChars: number
  /** Queries from the dropped output that programs still wait on. */
  salvaged: string
  /** Where the first dropped output stood. */
  droppedAt: number
  /** An earlier drop's gap among the scanned entries; only dropped output behind it moves. */
  earlierGap: { event: DataGapEvent; index: number } | null
}

function trimOldestOutput(
  batch: PendingStreamDataBatch,
  sessionId: string,
  excessChars: number,
  salvageDroppedData: (dropped: string) => string
): TrimmedOutput {
  const trimmed: TrimmedOutput = {
    droppedChars: 0,
    droppedSequenceChars: 0,
    salvaged: '',
    droppedAt: -1,
    earlierGap: null
  }
  const noteDropped = (data: string, sequenceChars: number, index: number): void => {
    trimmed.droppedSequenceChars += sequenceChars
    if (trimmed.salvaged.length < DROPPED_QUERY_SALVAGE_MAX_CHARS) {
      const salvaged = trimmed.salvaged + salvageDroppedData(data)
      trimmed.salvaged = salvaged.slice(0, DROPPED_QUERY_SALVAGE_MAX_CHARS)
    }
    if (trimmed.droppedAt === -1) {
      trimmed.droppedAt = index
    }
  }
  let toDrop = excessChars
  for (let i = 0; i < batch.queue.length && toDrop > 0; i++) {
    const entry = batch.queue[i]
    if (entry.sessionId !== sessionId) {
      continue
    }
    if (entry.control) {
      if (entry.control.event === 'dataGap') {
        trimmed.earlierGap = { event: entry.control, index: i }
      }
      continue
    }
    const sequenceChars = entry.sequenceChars ?? entry.data.length
    if (entry.data.length <= toDrop) {
      toDrop -= entry.data.length
      noteDropped(entry.data, sequenceChars, i)
      releaseDaemonStreamEntry(batch, entry)
      batch.queue.splice(i, 1)
      i--
      continue
    }
    const cut = clampToSafeSplitIndex(entry.data, 0, toDrop)
    if (cut > 0) {
      const cutSequenceChars = sequenceChars === 0 ? 0 : cut
      noteDropped(entry.data.slice(0, cut), cutSequenceChars, i)
      entry.data = entry.data.slice(cut)
      const remaining = sequenceChars - cutSequenceChars
      entry.sequenceChars = remaining === entry.data.length ? undefined : remaining
    }
    // Keeping a surrogate pair whole still counts as the full excess.
    toDrop = 0
  }
  trimmed.droppedChars = excessChars - toDrop
  return trimmed
}

/** Returns the queue position right after the gap. */
function publishGap(
  batch: PendingStreamDataBatch,
  sessionId: string,
  { droppedChars, droppedSequenceChars, droppedAt, earlierGap }: TrimmedOutput
): number {
  if (earlierGap) {
    const { payload } = earlierGap.event
    const priorSequenceChars = payload.sequenceChars ?? payload.droppedChars
    payload.droppedChars += droppedChars
    payload.sequenceChars = priorSequenceChars + droppedSequenceChars
    return earlierGap.index + 1
  }
  const gap = createStreamQueueEntry(sessionId, '', undefined, undefined, undefined, {
    type: 'event',
    event: 'dataGap',
    sessionId,
    payload: { droppedChars, sequenceChars: droppedSequenceChars }
  })
  const at = Math.max(0, droppedAt)
  batch.queue.splice(at, 0, accountDaemonStreamEntry(batch, gap))
  return at + 1
}

/** Gaps reset downstream previews, so kept tails may begin inside escapes; control events survive trimming. */
export function dropOldestQueuedForSession(
  batch: PendingStreamDataBatch,
  sessionId: string,
  keepTailChars: number,
  salvageDroppedData: (dropped: string) => string
): void {
  const queuedChars = batch.queuedCharsBySession.get(sessionId) ?? 0
  const excessChars = queuedChars - keepTailChars
  if (excessChars <= 0) {
    return
  }
  const trimmed = trimOldestOutput(batch, sessionId, excessChars, salvageDroppedData)
  const { droppedChars, salvaged } = trimmed
  if (droppedChars === 0) {
    return
  }
  batch.queuedChars += salvaged.length - droppedChars
  batch.queuedCharsBySession.set(
    sessionId,
    Math.max(0, queuedChars - droppedChars) + salvaged.length
  )
  if (!trimmed.earlierGap) {
    recordDaemonStreamBacklogEvent('backgroundKeepTailDrop', {
      sessionIdSuffix: sessionId.slice(-10),
      droppedChars
    })
  }
  const behindGap = publishGap(batch, sessionId, trimmed)
  if (salvaged.length > 0) {
    // Deliver salvaged queries after the gap so programs waiting on their replies can proceed.
    const queries = createStreamQueueEntry(sessionId, salvaged, 0, undefined, undefined, undefined)
    batch.queue.splice(behindGap, 0, accountDaemonStreamEntry(batch, queries))
  }
}
