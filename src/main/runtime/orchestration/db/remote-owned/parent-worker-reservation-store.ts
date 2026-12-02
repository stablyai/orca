import type { OrchestrationDb, OrchestrationDbConnection } from '../orchestration-db'
import type { RemoteRunLinkRow } from './remote-run-links'

type ReservationKey = { taskId: string; conversationId: string; requestKey: string }

export function bindParentWorkerReservation(
  db: OrchestrationDb,
  options: {
    link: RemoteRunLinkRow
    taskId: string
    requestKey: string
    parentInstanceId?: string
  }
): void {
  if (options.parentInstanceId) {
    db.db
      .prepare(`
      INSERT INTO parent_worker_reservations (task_id, conversation_id, request_key, parent_instance_id)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(task_id, conversation_id, request_key, parent_instance_id) DO NOTHING
    `)
      .run(
        options.taskId,
        options.link.conversation_id,
        options.requestKey,
        options.parentInstanceId
      )
  }
}

/** Convert the hold using the exact forwarded request, even if the Task has since been reset. */
export function settleParentWorkerReservation(
  db: OrchestrationDb,
  { taskId, conversationId, requestKey }: ReservationKey,
  dispatchId: string | null
): void {
  if (dispatchId) {
    db.db
      .prepare(`
      UPDATE parent_worker_reservations SET dispatch_id = ?
       WHERE task_id = ? AND conversation_id = ? AND request_key = ? AND dispatch_id IS NULL
    `)
      .run(dispatchId, taskId, conversationId, requestKey)
    return
  }
  db.db
    .prepare(`
    DELETE FROM parent_worker_reservations
     WHERE task_id = ? AND conversation_id = ? AND request_key = ?
  `)
    .run(taskId, conversationId, requestKey)
}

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
      LEFT JOIN remote_dispatches dispatch ON dispatch.dispatch_id = hold.dispatch_id
        AND dispatch.conversation_id = hold.conversation_id AND dispatch.task_id = hold.task_id
     WHERE hold.parent_instance_id = ?
       AND (dispatch.worker_state IS NULL OR dispatch.worker_state NOT IN ('failed', 'succeeded', 'stopped'))
  `)
    .all(parentInstanceId)
  return rows.map((row) => ({
    requestKey: String(row.request_key),
    dispatchId: typeof row.dispatch_id === 'string' ? row.dispatch_id : null,
    serverName: typeof row.server_name === 'string' ? row.server_name : 'the paired host'
  }))
}
