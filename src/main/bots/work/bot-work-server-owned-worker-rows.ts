// Server-owned worker rows, read on the orchestration reader thread.
// Kept free of runtime code so the reader worker's graph stays small.
import type { OrchestrationDbConnection } from '../../runtime/orchestration/db/orchestration-db'
import type { RemoteDispatchRow } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'

export type ServerOwnedWorkerRow = Pick<
  RemoteDispatchRow,
  | 'dispatch_id'
  | 'environment_id'
  | 'task_id'
  | 'status'
  | 'worker_state'
  | 'agent'
  | 'task_settled_here'
  | 'progress_note'
  | 'progress_updated_at'
  | 'created_at'
  | 'updated_at'
> & {
  spec: string
  task_title: string | null
  display_name: string | null
  link_state: string | null
  server_name: string | null
  asking_bot?: number
}

const SERVER_OWNED_WORKERS_SQL = `SELECT r.dispatch_id, r.environment_id, r.task_id, r.status,
  r.worker_state, r.agent, r.task_settled_here, r.progress_note, r.progress_updated_at,
  r.created_at, r.updated_at, t.spec, t.task_title, t.display_name,
  l.state AS link_state, l.server_name,
  r.dispatch_id IN (SELECT dispatch_id FROM remote_owned_questions WHERE ended IS NULL) AS asking_bot
  FROM remote_dispatches r JOIN tasks t ON t.id = r.task_id
  LEFT JOIN remote_run_links l ON l.conversation_id = r.conversation_id
  WHERE r.dispatch_id IN (SELECT value FROM json_each(?))`

export function readServerOwnedWorkerRows(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): ServerOwnedWorkerRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SERVER_OWNED_WORKERS_SQL selects exact ServerOwnedWorkerRow columns.
  return connection.db
    .prepare(SERVER_OWNED_WORKERS_SQL)
    .all(JSON.stringify(dispatchIds)) as ServerOwnedWorkerRow[]
}
