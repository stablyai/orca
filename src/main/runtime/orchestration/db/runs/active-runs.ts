import type { OrchestrationDb } from '../orchestration-db'

const ACTIVE_RUN_SQL = `SELECT 1 WHERE
  EXISTS (SELECT 1 FROM dispatch_contexts WHERE run_id = ?1 AND status IN ('pending', 'dispatched'))
  OR EXISTS (SELECT 1 FROM remote_dispatches WHERE run_id = ?1 AND status IN ('pending', 'dispatched') AND task_settled_here = 0)
  OR EXISTS (SELECT 1 FROM remote_run_links l JOIN remote_placements rp ON rp.conversation_id = l.conversation_id WHERE l.run_id = ?1 AND l.state = 'open' AND rp.state = 'reserved')
  OR EXISTS (SELECT 1 FROM tasks WHERE run_id = ?1 AND status IN ('pending', 'ready', 'dispatched', 'blocked'))
  OR EXISTS (SELECT 1 FROM decision_gates WHERE run_id = ?1 AND status = 'pending')
  OR EXISTS (SELECT 1 FROM messages WHERE to_handle = ?2 AND read = 0 AND delivery_contract = 'current_delivery')
  OR EXISTS (SELECT 1 FROM question_threads WHERE run_id = ?1 AND status = 'pending')
  OR EXISTS (SELECT 1 FROM remote_owned_questions WHERE run_id = ?1 AND ended IS NULL)
  OR EXISTS (SELECT 1 FROM open_bot_requests WHERE from_handle = ?2)`

/** The Runs with work still open: a worker, Task, gate, question, bot request or unread mail. */
export function activeRunIds(db: OrchestrationDb, runIds: readonly string[]): string[] {
  const active = db.db.prepare(ACTIVE_RUN_SQL)
  return runIds.filter((id) => active.get(id, `run:${id}`) !== undefined)
}
