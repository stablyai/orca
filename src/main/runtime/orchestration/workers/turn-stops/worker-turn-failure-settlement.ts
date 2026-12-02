// A worker turn that ended on a provider failure its own retries could not recover: the attempt is over.
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import {
  isSqliteStorageFailure,
  isTransientSqliteContention
} from '../../../../sqlite/sqlite-read-failure'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import {
  encodeTurnFailureResult,
  PROVIDER_TURN_FAILURE_KIND
} from '../../db/dispatch-context/dispatch-worker-result'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import { workerReportObservation } from '../reports/worker-report-observation'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { isWorkerStateIn, SETTLEABLE_WORKER_STATES } from '../reports/worker-report-admission'
import { describeStop } from './worker-turn-stop-wording'
import { hasRelayedWorkerReport } from '../../db/worker-presence/worker-presence-store'
import {
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerRequestError,
  type WorkerTurnStop,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { relayWorkerMail } from './worker-relay-mail'

/** Providers report these only once the turn has ended and their own stream retries are spent. Usage
 *  and rate limits, capacity, cancels and exits keep their rest reports: a message can still resume them. */
export function endsWorkerAttempt(error: Pick<WorkerRequestError, 'kind'>): boolean {
  return error.kind === PROVIDER_TURN_FAILURE_KIND
}

export type WorkerTurnFailure = {
  from: string
  /** Names the failed turn: the same turn seen again is the same failure. */
  turnKey: string
  requestError: WorkerRequestError
}

const SUBJECT = 'Worker failed on an error'

/** The one id of this turn's failure report, here and at a Run home: a repeat is a no-op. */
export function turnFailureReportId(dispatchId: string, turnKey: string): string {
  return stopReportId(dispatchId, `turn-failed:${turnKey}`)
}

class NotSettled extends Error {}

/** `unavailable`: the database or its disk failed the write (full, I/O); a later write can succeed. */
export type TurnFailureSettlement = 'settled' | 'refused' | 'contended' | 'unavailable' | 'failed'

/** Settles the exact attempt as failed and mails its coordinator, through the path a worker's own failed
 *  worker_done takes, in one write. Independent of worker presence, so no later rest can drop it. */
export function settleFailedWorkerTurn(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  failure: WorkerTurnFailure,
  deps: Pick<WorkerTurnStopReportDeps, 'notify' | 'isChatMailbox' | 'coordinatorApprovals'>
): TurnFailureSettlement {
  const dispatchId = workerTurnStopDispatchId(target)
  const id = turnFailureReportId(dispatchId, failure.turnKey)
  const stop: WorkerTurnStop = {
    from: failure.from,
    reason: 'errored',
    lastOutput: undefined,
    requestError: failure.requestError,
    settled: 'failed'
  }
  try {
    const settled =
      target.kind === 'local'
        ? settleLocalAttempt(db, target.dispatch.id, stop, id, deps)
        : relayRemoteAttempt(db, dispatchId, stop, id)
    return settled ? 'settled' : 'refused'
  } catch (error) {
    if (error instanceof NotSettled) {
      return 'refused'
    }
    if (isTransientSqliteContention(error)) {
      return 'contended'
    }
    console.warn('[orchestration] settling a failed worker turn failed', dispatchId, error)
    if (isSqliteStorageFailure(error)) {
      return 'unavailable'
    }
    // A full relay queue is a refusal; anything else is the database failing the write.
    return error instanceof OrchestrationError ? 'refused' : 'failed'
  }
}

/** This write has a turn-bound retry owner. Leave the connection's wait policy for other callers. */
function withoutBusyWait<T>(db: OrchestrationDb, write: () => T): T {
  const timeout = Number(db.db.pragma('busy_timeout', { simple: true }))
  db.db.pragma('busy_timeout = 0')
  try {
    return write()
  } finally {
    db.db.pragma(`busy_timeout = ${timeout}`)
  }
}

function settleLocalAttempt(
  db: OrchestrationDb,
  dispatchId: string,
  stop: WorkerTurnStop,
  id: string,
  deps: Pick<WorkerTurnStopReportDeps, 'notify' | 'isChatMailbox' | 'coordinatorApprovals'>
): boolean {
  // Read before any write: a repeat of a settled failure, or one Orca must not settle, costs no write.
  if (db.getMessageById(id)) {
    return true
  }
  const dispatch = db.getDispatchContextById(dispatchId)
  if (
    !dispatch ||
    (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
    // A stop the coordinator asked for, and live helpers, keep their own outcomes.
    db.isWorkerStopRequested(dispatchId) ||
    db.hasOpenHelperDispatch(dispatchId)
  ) {
    return false
  }
  const woken: [string, string][] = []
  const failedAt = new Date().toISOString()
  withoutBusyWait(db, () =>
    runLifecycleWriteTransaction(db.db, 'worker_turn_failure', () => {
      const mailbox = dispatchReportMailbox(db, dispatch)
      const message = escalateWorkerFailure(
        db,
        dispatch,
        {
          id,
          retryOnContention: true,
          from: stop.from,
          mailbox: () => mailbox,
          describe: (task) => ({
            subject: SUBJECT,
            body: describeStop(stop, {
              task,
              taskId: dispatch.task_id,
              dispatchId,
              chatCoordinator: deps.isChatMailbox?.(mailbox) === true,
              // The settlement below puts nothing back to ready: a retry names this attempt.
              taskReady: false,
              coordinatorApprovals: deps.coordinatorApprovals?.() === true
            })
          }),
          payload: {
            taskId: dispatch.task_id,
            dispatchId,
            handle: stop.from,
            ...stop.requestError?.facts,
            outcome: 'failed',
            failedAt
          }
        },
        (handle, type) => woken.push([handle, type])
      )
      if (!message) {
        throw new NotSettled()
      }
      // The settlement's record names the mail and its time, so a replay reads one failure.
      const settlement = db.settleWorkerReportInTransaction({
        taskId: dispatch.task_id,
        dispatchId,
        outcome: 'failed',
        observation: workerReportObservation(message),
        result: encodeTurnFailureResult({
          outcome: 'failed',
          messageId: id,
          reportedBy: stop.from,
          subject: message.subject,
          body: message.body,
          completedBy: stop.from,
          filesModified: [],
          reportPath: null,
          completedAt: failedAt,
          ...(stop.requestError?.kind ? { failureKind: stop.requestError.kind } : {})
        })
      })
      if (settlement.action !== 'settled' || settlement.duplicate) {
        throw new NotSettled()
      }
    })
  )
  // Committed is settled: a wake that fails does not unsettle it.
  for (const [handle, type] of woken) {
    try {
      deps.notify(handle, type)
    } catch (error) {
      console.warn('[orchestration] waking for a failed worker turn failed', handle, error)
    }
  }
  return true
}

/** A paired server's worker: its Run home settles the Dispatch from this worker_done, as from the worker's own. */
function relayRemoteAttempt(
  db: OrchestrationDb,
  dispatchId: string,
  stop: WorkerTurnStop,
  id: string
): boolean {
  if (hasRelayedWorkerReport(db, dispatchId, id)) {
    return true
  }
  const attachment = db.getRemoteDispatchAttachment(dispatchId)
  if (
    !attachment ||
    !isWorkerStateIn(SETTLEABLE_WORKER_STATES, attachment.state) ||
    // An unconfirmed stop the coordinator asked for keeps its own outcome.
    db.isWorkerStopRequested(dispatchId) ||
    // The worker's own worker_done goes first; the Run home settles by it.
    db.hasPendingFederatedWorkerReport(dispatchId)
  ) {
    return false
  }
  const failedAt = new Date().toISOString()
  return withoutBusyWait(db, () =>
    relayWorkerMail(db, attachment, {
      id,
      from: stop.from,
      subject: SUBJECT,
      body: describeStop(stop, {
        task: attachment.task_id,
        taskId: attachment.task_id,
        dispatchId,
        taskReady: false
      }),
      payload: {
        dispatchId,
        handle: stop.from,
        ...stop.requestError?.facts,
        failedAt
      },
      outcome: 'failed'
    })
  )
}
