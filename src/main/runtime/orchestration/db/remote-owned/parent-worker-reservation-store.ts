import type { OrchestrationDbConnection } from '../orchestration-db'

export const BIND_PARENT_WORKER_RESERVATION_SQL = `
  INSERT INTO parent_worker_reservations
    (task_id, conversation_id, request_key, attempt_id, parent_instance_id)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(task_id, conversation_id, request_key, parent_instance_id)
  DO UPDATE SET attempt_id = excluded.attempt_id, dispatch_id = NULL
`

export const CLEAR_PARENT_WORKER_RESERVATION_SQL = `
  DELETE FROM parent_worker_reservations
   WHERE task_id = ? AND conversation_id = ? AND request_key = ? AND attempt_id = ?
`

export const RECORD_PARENT_WORKER_DISPATCH_SQL = `
  UPDATE parent_worker_reservations SET dispatch_id = ?
   WHERE task_id = ? AND conversation_id = ? AND request_key = ? AND attempt_id = ?
`

export function readParentWorkerReservations(
  db: OrchestrationDbConnection,
  parentInstanceId: string
) {
  // A read-only connection can open a profile that this version has never migrated.
  if (
    !db.db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'parent_worker_reservations'"
      )
      .get()
  ) {
    return []
  }
  const rows = db.db
    .prepare(`
    SELECT hold.request_key, hold.dispatch_id, link.server_name
      FROM parent_worker_reservations hold
      LEFT JOIN remote_run_links link ON link.conversation_id = hold.conversation_id
     WHERE hold.parent_instance_id = ?
  `)
    .all(parentInstanceId)
  return rows.map((row) => ({
    requestKey: String(row.request_key),
    dispatchId: typeof row.dispatch_id === 'string' ? row.dispatch_id : null,
    serverName: typeof row.server_name === 'string' ? row.server_name : 'the paired host'
  }))
}
