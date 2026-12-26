import {
  isWorkerTimeBudgetMinutes,
  workerTimeBudgetDeadlineMs
} from '#shared/orchestration/workers/worker-time-budget'
import type { OrchestrationDbConnection } from '../orchestration-db'

export type OpenWorkerTimeBudget = { dispatchId: string; minutes: number; deadlineMs: number }

/** Every open Dispatch started with `--budget-minutes`, with when its budget runs out. */
export function readOpenWorkerTimeBudgets({
  db
}: OrchestrationDbConnection): OpenWorkerTimeBudget[] {
  return db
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
    .flatMap(({ id, created_at: createdAt, minutes }) => {
      if (
        typeof id !== 'string' ||
        typeof createdAt !== 'string' ||
        !isWorkerTimeBudgetMinutes(minutes)
      ) {
        return []
      }
      const deadlineMs = workerTimeBudgetDeadlineMs(createdAt, minutes)
      return deadlineMs === null ? [] : [{ dispatchId: id, minutes, deadlineMs }]
    })
}
