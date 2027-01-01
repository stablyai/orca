import type { OrchestrationDb } from '../orchestration-db'
import { ABANDONED_HERE } from '../remote-owned/remote-dispatch-records'
import { TURN_UNPROVEN_STAGE } from '../worker-dispatch/worker-stop-turn-proof'

/** How the Task's latest worker provably ended: 'stopped' (given up too), 'closed' or null. A crash
 *  and a turn that may outlive its stop are no proof. */
const WORKER_ENDED_SQL = `CASE WHEN EXISTS (SELECT 1 FROM remote_placements WHERE task_id = t.id) THEN
    (SELECT 'stopped' FROM remote_placements p JOIN remote_dispatches r ON r.dispatch_id = p.dispatch_id
      WHERE p.task_id = t.id AND (r.worker_state = 'stopped' OR r.task_settled_here = ${ABANDONED_HERE}))
  ELSE (SELECT CASE
      WHEN w.state = 'stopped' OR COALESCE(w.stage, d.last_failure) = 'abandoned' THEN 'stopped'
      -- Answering a decision after the close readies the Task on purpose; both times to the second.
      WHEN d.termination_reason = 'operator_close' AND NOT EXISTS (SELECT 1 FROM decision_gates g
        WHERE g.task_id = t.id AND datetime(g.resolved_at) >= datetime(d.completed_at)) THEN 'closed' END
    FROM dispatch_contexts d LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
    WHERE d.task_id = t.id ORDER BY d.rowid DESC LIMIT 1) END`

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
    OR (t.status IN ('ready', 'blocked') AND (EXISTS (SELECT 1 FROM undecided_gone_workers WHERE run_id = t.run_id)
      OR EXISTS (SELECT 1 FROM remote_dispatches WHERE run_id = t.run_id AND (stop_owed = 1
        OR (task_id = t.id AND worker_state = 'abandoned' AND task_settled_here <> ${ABANDONED_HERE})))
      -- An earlier attempt's turn may still run beside a retry that ended.
      OR EXISTS (SELECT 1 FROM dispatch_contexts d JOIN worker_dispatches w ON w.dispatch_id = d.id
        WHERE d.task_id = t.id AND w.stage = '${TURN_UNPROVEN_STAGE}')))
    OR (t.status = 'blocked' AND ${WORKER_ENDED_SQL} IS NULL)
    OR (t.status = 'ready' AND ${WORKER_ENDED_SQL} IS NOT 'closed')`)

/** The Runs with work still open: a worker, Task, gate, question, bot request or unread mail. With
 *  `unfinished`, not one that only has a Task whose worker provably ended, once that is
 *  reported and its Run owes no server a stop. */
export function activeRunIds(
  db: OrchestrationDb,
  runIds: readonly string[],
  only?: 'unfinished'
): string[] {
  const active = db.db.prepare(only ? UNFINISHED_RUN_SQL : ACTIVE_RUN_SQL)
  return runIds.filter((id) => active.get(id, `run:${id}`) !== undefined)
}
