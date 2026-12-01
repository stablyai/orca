import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  formatWorkingTurnFence,
  nextWorkerPresence,
  readMaxMessageSequence,
  readMaxRelaySequence,
  readWorkerPresence,
  writeWorkerPresence
} from '../../db/worker-presence/worker-presence-store'
import { workerTurnStopDispatchId, type WorkerTurnStopDispatch } from './worker-turn-stop-report'
import { PASSIVE_USAGE_LIMIT_NOTE_PREFIX } from './chat-worker-error-escalation'
import { extractPassiveUsageLimitOrigin } from './chat-worker-usage-limit-stall-read'

/** A turn began: its worker's rest, if any, is over, and a start left unknown is proven to have run. */
export function observeWorkerWorking(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  /** A turn that began after the worker stopped, though nothing recorded the stop: a new fact. */
  newTurn: boolean
): void {
  const dispatchId = workerTurnStopDispatchId(target)
  const current = readWorkerPresence(db, dispatchId)
  const fence =
    current?.presence === 'working' && !newTurn
      ? current.fence
      : formatWorkingTurnFence(
          (current?.generation ?? 0) + 1,
          target.kind === 'local'
            ? readMaxMessageSequence(db)
            : readMaxRelaySequence(db, dispatchId)
        )
  // Carry the original passive usage-limit promise across Orca's auto-continue turn so a repeat
  // limit without new coordinator mail preserves the original stall deadline.
  const carriedOrigin =
    target.kind === 'local' &&
    current?.presence === 'resting' &&
    current.fence?.startsWith('request:')
      ? extractPassiveUsageLimitOrigin(dispatchId, current)
      : null
  const next = nextWorkerPresence(current, {
    presence: 'working',
    fence,
    report: carriedOrigin ? JSON.stringify({ usageLimitHoldOrigin: carriedOrigin }) : null
  })
  if (next.changed) {
    writeWorkerPresence(db, dispatchId, next)
    if (
      target.kind === 'local' &&
      current?.presence === 'resting' &&
      current.fence?.startsWith('request:')
    ) {
      db.clearWorkerProgressIfPrefix({ dispatchId, prefix: PASSIVE_USAGE_LIMIT_NOTE_PREFIX })
    }
  }
  if (target.kind === 'local') {
    confirmUnknownWorkerStart(db, dispatchId)
  }
}

/** A turn seen begin proves a start left unknown ran: its worker is ready. */
export function confirmUnknownWorkerStart(db: OrchestrationDb, dispatchId: string): void {
  if (
    db.getWorkerDispatch(dispatchId)?.state !== 'start_unknown' ||
    db.getDispatchContextById(dispatchId)?.status !== 'pending'
  ) {
    return
  }
  try {
    db.markWorkerDispatchReady(dispatchId, undefined, 'start_unknown')
  } catch (error) {
    console.warn('[orchestration] confirming a worker start failed', dispatchId, error)
  }
}
