import {
  isWorkerTimeBudgetMinutes,
  workerTimeBudgetDeadlineMs
} from '../../../../../shared/orchestration/workers/worker-time-budget'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import { stopReportId } from '../turn-stops/worker-turn-stop-report'

export type OpenWorkerTimeBudget = { dispatchId: string; minutes: number; deadlineMs: number }

/** One report per Dispatch: writing it twice is a no-op. */
export function workerTimeBudgetReportId(dispatchId: string): string {
  return stopReportId(dispatchId, 'time-budget')
}

/** Every open Dispatch started with `--budget-minutes`, with when its budget runs out. */
export function listOpenWorkerTimeBudgets(db: OrchestrationDb): OpenWorkerTimeBudget[] {
  return db.db
    .prepare(
      `SELECT d.id AS id, d.created_at AS created_at,
              json_extract(w.start_options, '$.budgetMinutes') AS minutes
         FROM dispatch_contexts d
         JOIN worker_dispatches w ON w.dispatch_id = d.id
        WHERE d.status IN ('pending', 'dispatched')
          AND json_valid(w.start_options)
          AND json_type(w.start_options, '$.budgetMinutes') = 'integer'`
    )
    .all()
    .flatMap((row) => {
      const { id, created_at: createdAt, minutes } = row
      if (typeof id !== 'string' || typeof createdAt !== 'string') {
        return []
      }
      const deadlineMs = isWorkerTimeBudgetMinutes(minutes)
        ? workerTimeBudgetDeadlineMs(createdAt, minutes)
        : null
      return deadlineMs === null || !isWorkerTimeBudgetMinutes(minutes)
        ? []
        : [{ dispatchId: id, minutes, deadlineMs }]
    })
}

/** Tells the worker's coordinator once that it is past its budget, and leaves the worker alone.
 *  `sent`: the report is in mail. `settled`: none is owed now (settled, or a stop is under way).
 *  `failed`: it could not be stored. */
export function reportWorkerTimeBudgetOverrun(
  db: OrchestrationDb,
  budget: OpenWorkerTimeBudget,
  notify: (handle: string, messageType: string, committedEscalationId?: string) => void,
  now: number
): 'sent' | 'settled' | 'failed' {
  const { dispatchId, minutes } = budget
  const id = workerTimeBudgetReportId(dispatchId)
  const dispatch = db.getDispatchContextById(dispatchId)
  const stop = db.getWorkerDispatch(dispatchId)?.state
  // A stop under way or proven says what happened itself; one left unknown may still be running.
  if (
    !dispatch ||
    (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
    stop === 'stopping' ||
    stop === 'stopped' ||
    db.getMessageById(id)
  ) {
    return 'settled'
  }
  const stopUnknown = stop === 'stop_unknown'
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
  return sent !== null || db.getMessageById(id) !== undefined ? 'sent' : 'failed'
}
