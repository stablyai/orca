// A chat's workers a paired server runs as its own (worker-start --on), read here from this Orca's
// record of them: the chat's dock and sessionWorkers show the same Dispatches.
import type { OrchestrationDbConnection } from '../orchestration-db'
import { ABANDONED_HERE, isRemoteDispatchTerminal } from './remote-dispatch-records'

export type RemoteWorkerSessionRow = {
  dispatch_id: string
  environment_id: string
  run_id: string
  task_id: string
  status: string
  worker_state: string | null
  last_failure: string | null
  agent: string | null
  last_report: string | null
  dispatched_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
  progress_note: string | null
  progress_updated_at: string | null
  task_settled_here: number
  worktree_id: string | null
  creator_turn_source: 'connector' | null
  link_state: string | null
  server_name: string | null
  spec: string | null
  task_title: string | null
  display_name: string | null
}

const REMOTE_WORKER_SESSION_ROWS_SQL = `SELECT rd.dispatch_id, rd.environment_id, rd.run_id, rd.task_id,
  rd.status, rd.worker_state, rd.last_failure, rd.agent, rd.last_report, rd.dispatched_at,
  rd.completed_at, rd.created_at, rd.updated_at, rd.progress_note, rd.progress_updated_at,
  rd.task_settled_here, rd.worktree_id, rd.creator_turn_source, l.state AS link_state,
  l.server_name, t.spec, t.task_title, t.display_name
  FROM remote_dispatches rd INDEXED BY idx_remote_dispatches_creator_session
  LEFT JOIN tasks t ON t.id = rd.task_id
  LEFT JOIN remote_run_links l ON l.conversation_id = rd.conversation_id
  WHERE rd.creator_orca_session_id = ?
  ORDER BY rd.rowid DESC`

/** The server-owned Dispatches a chat created, newest first; with `connectorOnly`, only those a turn
 *  its connector conversation woke started. */
export function listRemoteWorkerDispatchesByCreatorSession(
  db: OrchestrationDbConnection,
  sessionId: string,
  connectorOnly = false
): RemoteWorkerSessionRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: REMOTE_WORKER_SESSION_ROWS_SQL selects exactly RemoteWorkerSessionRow's columns.
  const rows = db.db
    .prepare(REMOTE_WORKER_SESSION_ROWS_SQL)
    .all(sessionId) as RemoteWorkerSessionRow[]
  return connectorOnly ? rows.filter((row) => row.creator_turn_source === 'connector') : rows
}

/** The server's Dispatch and its worker never leave a terminal state; a closed link no longer
 *  reports it, so only a terminal record proves it ended there. */
export function remoteWorkerIsTerminal(
  row: Pick<RemoteWorkerSessionRow, 'status' | 'worker_state' | 'task_settled_here'>
): boolean {
  return (
    row.task_settled_here === ABANDONED_HERE ||
    isRemoteDispatchTerminal({ status: row.status, worker_state: row.worker_state })
  )
}
