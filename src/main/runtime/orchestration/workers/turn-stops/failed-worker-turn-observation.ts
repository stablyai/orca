import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  nextWorkerPresence,
  readWorkerPresence,
  writeWorkerPresence,
  type WorkerPresenceRow
} from '../../db/worker-presence/worker-presence-store'
import {
  reportWorkerTurnFailure,
  workerFailureBody,
  type WorkerTurnFailure
} from '../reports/worker-turn-failure-report'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

function incarnation(target: WorkerTurnStopDispatch): string | null {
  return (target.kind === 'local' ? target.dispatch : target.attachment).process_incarnation
}

/** A failed turn owes one settlement, even if the DB or its relay cannot take the report yet. */
export function observeFailedWorkerTurn(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  fence: string,
  error: WorkerTurnFailure,
  deps: WorkerTurnStopReportDeps
): boolean {
  const dispatchId = workerTurnStopDispatchId(target)
  const before = readWorkerPresence(db, dispatchId)
  const failure = { from: error.from, text: workerFailureBody(error), kind: error.kind }
  const pending = nextWorkerPresence(before, {
    presence: 'resting',
    fence,
    report: JSON.stringify({
      failedTurn: { processIncarnation: incarnation(target), error: failure },
      // An older build can still send its normal error escalation after a downgrade.
      from: failure.from,
      reason: 'errored',
      legacyStopKey: fence,
      requestError: {
        text: failure.text,
        kind: failure.kind,
        facts: { turnOutcome: 'failure', failureKind: failure.kind }
      }
    })
  })
  const stored = (): void =>
    writeWorkerPresence(db, dispatchId, {
      ...pending,
      report: null,
      reportedGeneration: pending.generation
    })
  const attempt = (): boolean => {
    try {
      const now = readWorkerPresence(db, dispatchId)
      const same = now?.generation === pending.generation && now.fence === fence
      if (same ? !now.report : now?.generation !== before?.generation) {
        return true
      }
      if (reportWorkerTurnFailure(db, target, failure, deps, stored)) {
        return true
      }
      if (!same) {
        writeWorkerPresence(db, dispatchId, pending)
      }
    } catch (error) {
      console.warn('[orchestration] could not retain a failed worker turn', dispatchId, error)
    }
    return false
  }
  const decided = attempt()
  if (!decided) {
    deps.failureRetries?.defer(db, dispatchId, attempt)
  }
  return decided
}

/** A saved failure superseded by another process is retired without mailing its Run. */
export function reconsiderFailedWorkerTurn(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  row: WorkerPresenceRow,
  deps: WorkerTurnStopReportDeps
): boolean | undefined {
  if (!row.report?.startsWith('{"failedTurn":') || !row.fence) {
    return undefined
  }
  // Only observeFailedWorkerTurn writes this member of the local presence record.
  let saved: { failedTurn?: { processIncarnation: string | null; error: WorkerTurnFailure } }
  try {
    saved = JSON.parse(row.report)
  } catch {
    return undefined
  }
  const failure = saved?.failedTurn
  if (!failure) {
    return undefined
  }
  if (failure.processIncarnation !== incarnation(target)) {
    writeWorkerPresence(db, workerTurnStopDispatchId(target), {
      ...row,
      report: null,
      reportedGeneration: row.generation
    })
    return false
  }
  return observeFailedWorkerTurn(db, target, row.fence, failure.error, deps)
}
