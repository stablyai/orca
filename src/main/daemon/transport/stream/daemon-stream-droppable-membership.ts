import {
  backgroundSessionDropCapChars,
  backgroundSessionKeepTailChars,
  dropOldestQueuedForSession
} from './daemon-stream-keep-tail-drop'
import type { PendingStreamDataBatch } from './daemon-stream-data-batch'

/** True when dropping may have changed earlier queue entries. */
export function evaluateDroppableEnqueue(
  batch: PendingStreamDataBatch,
  sessionId: string,
  queuedBefore: number,
  queuedAfter: number,
  isSessionDroppable: (sessionId: string) => boolean,
  salvageDroppedData: (dropped: string) => string
): boolean {
  batch.largestQueuedSessionChars = Math.max(batch.largestQueuedSessionChars, queuedAfter)
  let sessionDroppable: boolean
  if (queuedBefore <= 0) {
    sessionDroppable = isSessionDroppable(sessionId)
    if (queuedAfter > 0 && sessionDroppable) {
      batch.droppableQueuedSessionIds.add(sessionId)
    } else {
      batch.droppableQueuedSessionIds.delete(sessionId)
    }
  } else {
    sessionDroppable = batch.droppableQueuedSessionIds.has(sessionId)
  }
  if (!sessionDroppable) {
    return false
  }

  const droppableQueued = batch.droppableQueuedSessionIds.size
  const dropCap = backgroundSessionDropCapChars(droppableQueued)
  if (batch.largestQueuedSessionChars <= dropCap) {
    batch.lastEvaluatedDroppableSessionCount = droppableQueued
    return false
  }
  const keepTail = backgroundSessionKeepTailChars(droppableQueued)
  if (queuedAfter > dropCap) {
    dropOldestQueuedForSession(batch, sessionId, keepTail, salvageDroppedData)
  }
  if (droppableQueued > (batch.lastEvaluatedDroppableSessionCount ?? 0)) {
    // Shared budget tightened, so producers that stopped enqueueing must also be re-trimmed.
    for (const [queuedSessionId, queued] of Array.from(batch.queuedCharsBySession)) {
      if (
        queued > dropCap &&
        queuedSessionId !== sessionId &&
        batch.droppableQueuedSessionIds.has(queuedSessionId)
      ) {
        dropOldestQueuedForSession(batch, queuedSessionId, keepTail, salvageDroppedData)
      }
    }
  }
  batch.lastEvaluatedDroppableSessionCount = droppableQueued
  return true
}

export function refreshDroppableSessionMembership(
  batches: Iterable<PendingStreamDataBatch>,
  sessionId: string,
  droppable: boolean
): void {
  for (const batch of batches) {
    if ((batch.queuedCharsBySession.get(sessionId) ?? 0) > 0 && droppable) {
      batch.droppableQueuedSessionIds.add(sessionId)
    } else {
      batch.droppableQueuedSessionIds.delete(sessionId)
    }
  }
}
