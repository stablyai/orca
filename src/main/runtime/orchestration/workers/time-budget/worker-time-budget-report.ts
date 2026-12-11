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

/** Tells the worker's coordinator once that it is past its budget. The worker is left running:
 *  `sent` and `settled` owe nothing more, `failed` is owed again later. */
export function reportWorkerTimeBudgetOverrun(
  db: OrchestrationDb,
  budget: OpenWorkerTimeBudget,
  notify: (handle: string, messageType: string) => void,
  now: number
): 'sent' | 'settled' | 'failed' {
  const { dispatchId, minutes } = budget
  const id = workerTimeBudgetReportId(dispatchId)
  const dispatch = db.getDispatchContextById(dispatchId)
  if (
    !dispatch ||
    (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
    db.isWorkerStopRequested(dispatchId) ||
    db.getMessageById(id)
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
        body: `Worker ${from} has run ${elapsedMinutes} min on task ${task}, past its ${minutes} min time budget, without reporting done. Nothing was stopped: read its output with worker-read, ask it to report, or stop it with worker-stop.`
      }),
      payload: {
        taskId: dispatch.task_id,
        dispatchId,
        handle: from,
        timeBudget: {
          minutes,
          deadlineAt: new Date(budget.deadlineMs).toISOString(),
          elapsedMinutes
        }
      }
    },
    notify
  )
  return sent !== null || db.getMessageById(id) !== undefined ? 'sent' : 'failed'
}
