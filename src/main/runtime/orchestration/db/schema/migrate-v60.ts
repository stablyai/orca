import { CANCELLED_TASK_RESULT } from '#shared/orchestration/orchestration-task-cancellation'
import type Database from '../../../../sqlite/sync-database'

/** Ends Tasks left blocked or ready by a worker that was stopped, abandoned or closed, once, by the
 *  rule cancelTaskOfEndedWorker applies since. Only the latest attempt counts. */
export function migrateV60(db: Database.Database, current: number): void {
  if (current >= 60) {
    return
  }
  db.prepare(
    `UPDATE tasks SET status = 'failed', result = ?, completed_at = ?
     WHERE status IN ('blocked', 'ready')
       AND NOT EXISTS (SELECT 1 FROM decision_gates g WHERE g.task_id = tasks.id AND g.status = 'pending')
       AND COALESCE(
         (SELECT COALESCE(r.worker_state, 'starting') FROM remote_placements p
           LEFT JOIN remote_dispatches r ON r.dispatch_id = p.dispatch_id WHERE p.task_id = tasks.id),
         (SELECT CASE d.termination_reason WHEN 'operator_close' THEN 'closed' ELSE COALESCE(w.state, d.last_failure) END
           FROM dispatch_contexts d LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
           WHERE d.task_id = tasks.id ORDER BY d.rowid DESC LIMIT 1)
       ) IN ('closed', CASE status WHEN 'blocked' THEN 'stopped' END, CASE status WHEN 'blocked' THEN 'abandoned' END)`
  ).run(CANCELLED_TASK_RESULT, new Date().toISOString())
}
