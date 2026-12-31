import type { OrchestrationDb } from '../orchestration-db'
import { ABANDONED_HERE } from '../remote-owned/remote-dispatch-records'

/** How the Task's latest worker provably ended. A crash is not listed: its Task is meant to restart. */
const WORKER_ENDED_SQL = `COALESCE(
  (SELECT CASE r.task_settled_here WHEN ${ABANDONED_HERE} THEN 'abandoned' ELSE COALESCE(r.worker_state, 'starting') END
    FROM remote_placements p LEFT JOIN remote_dispatches r ON r.dispatch_id = p.dispatch_id WHERE p.task_id = t.id),
  (SELECT CASE WHEN d.termination_reason IS NOT 'operator_close' THEN COALESCE(w.state, d.last_failure)
      -- Answering a decision after the close readies the Task on purpose.
      WHEN NOT EXISTS (SELECT 1 FROM decision_gates g WHERE g.task_id = t.id AND julianday(g.resolved_at) >= julianday(d.completed_at)) THEN 'closed' END
    FROM dispatch_contexts d LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
    WHERE d.task_id = t.id ORDER BY d.rowid DESC LIMIT 1), '')`

const activeRunSql = (openTask: string): string => `SELECT 1 WHERE
  EXISTS (SELECT 1 FROM dispatch_contexts WHERE run_id = ?1 AND status IN ('pending', 'dispatched'))
  OR EXISTS (SELECT 1 FROM remote_dispatches WHERE run_id = ?1 AND status IN ('pending', 'dispatched') AND task_settled_here = 0)
  OR EXISTS (SELECT 1 FROM remote_run_links l JOIN remote_placements rp ON rp.conversation_id = l.conversation_id WHERE l.run_id = ?1 AND l.state = 'open' AND rp.state = 'reserved')
  OR EXISTS (SELECT 1 FROM tasks t WHERE t.run_id = ?1 AND (${openTask}))
  OR EXISTS (SELECT 1 FROM decision_gates WHERE run_id = ?1 AND status = 'pending')
  OR EXISTS (SELECT 1 FROM messages WHERE to_handle = ?2 AND read = 0 AND delivery_contract = 'current_delivery')
  OR EXISTS (SELECT 1 FROM question_threads WHERE run_id = ?1 AND status = 'pending')
  OR EXISTS (SELECT 1 FROM remote_owned_questions WHERE run_id = ?1 AND ended IS NULL)
  OR EXISTS (SELECT 1 FROM open_bot_requests WHERE from_handle = ?2)`

const ACTIVE_RUN_SQL = activeRunSql("t.status IN ('pending', 'ready', 'dispatched', 'blocked')")
const UNFINISHED_RUN_SQL = activeRunSql(`t.status IN ('pending', 'dispatched')
    OR (t.status = 'blocked' AND ${WORKER_ENDED_SQL} NOT IN ('stopped', 'abandoned', 'closed'))
    OR (t.status = 'ready' AND ${WORKER_ENDED_SQL} <> 'closed')`)

/** The Runs with work still open: a worker, Task, gate, question, bot request or unread mail. With
 *  `unfinished`, not one that only has a Task left behind by a worker that was stopped, abandoned or
 *  closed: it can start again, but nothing is waiting for it. */
export function activeRunIds(
  db: OrchestrationDb,
  runIds: readonly string[],
  only?: 'unfinished'
): string[] {
  const active = db.db.prepare(only ? UNFINISHED_RUN_SQL : ACTIVE_RUN_SQL)
  return runIds.filter((id) => active.get(id, `run:${id}`) !== undefined)
}
