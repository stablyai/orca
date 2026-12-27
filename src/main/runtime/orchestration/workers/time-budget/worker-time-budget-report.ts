import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OpenWorkerTimeBudget } from '../../db/worker-dispatch/open-worker-time-budgets'
import { isStopStrandedByAnotherRuntime } from '../../db/worker-dispatch/worker-awaiting-agent-stage'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import { stopReportId } from '../turn-stops/worker-turn-stop-report'

export type WorkerTimeBudgetReportDeps = {
  /** This run of Orca: a stop another run began can no longer report its outcome. */
  runtimeId: string
  notify: (handle: string, messageType: string, committedEscalationId?: string) => void
}

/** One report per Dispatch: writing it twice is a no-op. */
export function workerTimeBudgetReportId(dispatchId: string): string {
  return stopReportId(dispatchId, 'time-budget')
}

/** Tells the worker's coordinator once that it is past its budget, and leaves the worker alone.
 *  `sent`: the report is in mail. `settled`: none is owed now (settled, or a stop is under way).
 *  `failed`: it could not be stored. */
export function reportWorkerTimeBudgetOverrun(
  db: OrchestrationDb,
  budget: OpenWorkerTimeBudget,
  { runtimeId, notify }: WorkerTimeBudgetReportDeps,
  now: number
): 'sent' | 'settled' | 'failed' {
  const { dispatchId, minutes } = budget
  const id = workerTimeBudgetReportId(dispatchId)
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  // No one is left to say how a stop cut by a restart ended, so its worker may still be running.
  const stopUnknown =
    worker !== undefined &&
    (worker.state === 'stop_unknown' || isStopStrandedByAnotherRuntime(worker, runtimeId))
  // A stop under way or proven says what happened itself.
  if (
    !dispatch ||
    (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
    (worker?.state === 'stopping' && !stopUnknown) ||
    worker?.state === 'stopped' ||
    db.inbox.getMessageById(id)
  ) {
    return 'settled'
  }
  const from = dispatch.assignee_handle ?? `dispatch:${dispatchId}`
  const elapsedMinutes = Math.round((now - budget.deadlineMs) / 60_000) + minutes
  const sent = escalateWorkerFailure(
    db,
    dispatch,
    {
      id,
      from,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe: (task) => ({
        subject: 'Worker is over its time budget',
        body: stopUnknown
          ? `Worker ${from} has run ${elapsedMinutes} min on task ${task}, past its ${minutes} min time budget, without reporting done. A stop was requested and its outcome is unconfirmed, so it may still be running: inspect it with worker-show before acting.`
          : `Worker ${from} has run ${elapsedMinutes} min on task ${task}, past its ${minutes} min time budget, without reporting done. Nothing was stopped: read its output with worker-read, ask it to report, or stop it with worker-stop.`
      }),
      payload: {
        taskId: dispatch.task_id,
        dispatchId,
        handle: from,
        ...(stopUnknown ? { stopUnconfirmed: true } : {}),
        timeBudget: {
          minutes,
          deadlineAt: new Date(budget.deadlineMs).toISOString(),
          elapsedMinutes
        }
      }
    },
    // The id lets a wake that fails be retried for the stored report.
    (handle, messageType) => notify(handle, messageType, id)
  )
  return sent !== null || db.inbox.getMessageById(id) !== undefined ? 'sent' : 'failed'
}
