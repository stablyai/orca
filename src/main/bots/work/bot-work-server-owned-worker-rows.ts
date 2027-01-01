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
  root_id: string
  spec: string | null
  task_title: string | null
  display_name: string | null
  link_state: string | null
  server_name: string | null
}

const SERVER_OWNED_WORKERS_SQL = `WITH RECURSIVE chain(root_id, dispatch_id, conversation_id, depth, visited) AS (
    SELECT r0.dispatch_id, r0.dispatch_id, r0.conversation_id, 0, ',' || r0.dispatch_id || ','
    FROM json_each(?) j
    JOIN remote_dispatches r0 ON r0.dispatch_id = j.value
    UNION ALL
    SELECT c.root_id, f.dispatch_id, c.conversation_id, c.depth + 1, c.visited || f.dispatch_id || ','
    FROM chain c
    JOIN remote_dispatches f
      ON f.follow_up_of_dispatch_id = c.dispatch_id
     AND f.conversation_id = c.conversation_id
    WHERE INSTR(c.visited, ',' || f.dispatch_id || ',') = 0
  ),
  latest AS (
    SELECT root_id, dispatch_id
    FROM (
      SELECT root_id, dispatch_id,
        ROW_NUMBER() OVER (PARTITION BY root_id ORDER BY depth DESC, dispatch_id DESC) AS rn
      FROM chain
    )
    WHERE rn = 1
  )
  SELECT latest.root_id, r.dispatch_id, r.environment_id, r.task_id, r.status,
    r.worker_state, r.agent, r.task_settled_here, r.progress_note, r.progress_updated_at,
    r.created_at, r.updated_at,
    COALESCE(t.spec, rt.spec) AS spec,
    COALESCE(t.task_title, rt.task_title) AS task_title,
    COALESCE(t.display_name, rt.display_name) AS display_name,
    l.state AS link_state, l.server_name
  FROM latest
  JOIN remote_dispatches r ON r.dispatch_id = latest.dispatch_id
  LEFT JOIN remote_dispatches root_rd ON root_rd.dispatch_id = latest.root_id
  LEFT JOIN tasks t ON t.id = r.task_id
  LEFT JOIN tasks rt ON rt.id = root_rd.task_id
  LEFT JOIN remote_run_links l ON l.conversation_id = r.conversation_id`

export function readServerOwnedWorkerRows(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): ServerOwnedWorkerRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SERVER_OWNED_WORKERS_SQL selects exact ServerOwnedWorkerRow columns.
  return connection.db
    .prepare(SERVER_OWNED_WORKERS_SQL)
    .all(JSON.stringify(dispatchIds)) as ServerOwnedWorkerRow[]
}
