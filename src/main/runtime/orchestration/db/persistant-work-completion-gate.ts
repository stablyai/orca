import type { OrchestrationDb } from './orchestration-db'
import { persistantRow, persistantRows } from './persistant-sql-rows'
import type { PersistantWork } from '../../../../shared/orchestration/persistant-work-board'

/** Enforce evidence, worker settlement, review, and decision requirements before completion. */
export function assertPersistantWorkCanComplete(db: OrchestrationDb, work: PersistantWork): void {
  const dispatches = persistantRows<{ status: string }>(
    db,
    'SELECT d.status FROM dispatch_contexts d JOIN persistant_work_dispatches p ON p.dispatch_id=d.id WHERE p.work_id=?',
    work.id
  )
  if (dispatches.length === 0) {
    throw new Error('Persistant work cannot complete without execution evidence')
  }
  if (
    dispatches.some((dispatch) => ['pending', 'dispatched', 'starting'].includes(dispatch.status))
  ) {
    throw new Error('Persistant work cannot complete while workers are still running')
  }
  if (dispatches.some((dispatch) => ['failed', 'circuit_broken'].includes(dispatch.status))) {
    throw new Error('Persistant work cannot complete while a worker has failed')
  }
  const asksForReview =
    /(?:review|independent|verify|\u590d\u6838|\u72ec\u7acb|\u5ba1\u67e5)/i.test(
      `${work.objective}\n${work.acceptance}`
    )
  if (
    asksForReview &&
    !persistantRows<{ start_options: string }>(
      db,
      `SELECT COALESCE(w.start_options, '{}') AS start_options FROM dispatch_contexts d
       LEFT JOIN worker_dispatches w ON w.dispatch_id=d.id
       JOIN persistant_work_dispatches p ON p.dispatch_id=d.id
       WHERE p.work_id=?`,
      work.id
    ).some((dispatch) => {
      try {
        return JSON.parse(dispatch.start_options).reviewBeforeDone === true
      } catch {
        return false
      }
    })
  ) {
    throw new Error('Persistant work cannot complete without an independent review')
  }
  const pendingDecision = persistantRow<{ id: string }>(
    db,
    `SELECT g.id FROM decision_gates g
     JOIN dispatch_contexts d ON d.task_id=g.task_id
     JOIN persistant_work_dispatches p ON p.dispatch_id=d.id
     WHERE p.work_id=? AND g.status='pending' LIMIT 1`,
    work.id
  )
  if (pendingDecision) {
    throw new Error('Persistant work cannot complete with an unresolved decision')
  }
}
