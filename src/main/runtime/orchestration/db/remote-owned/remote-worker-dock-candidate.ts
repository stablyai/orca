export function remoteWorkerDockCandidateSql(row: 'OLD' | 'NEW' | 'rd'): string {
  return `(${row}.task_settled_here = 0 AND ${remoteWorkerPendingSql(row)})`
}

export function remoteWorkerPendingSql(row: 'OLD' | 'NEW' | 'rd'): string {
  return `(${row}.status IN ('pending', 'dispatched') AND (${row}.task_settled_here = 0 OR ${row}.stop_owed = 1)
    AND (${row}.worker_state IS NULL
      OR ${row}.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned'))
    AND EXISTS (SELECT 1 FROM main.remote_run_links link
      WHERE link.conversation_id = ${row}.conversation_id AND link.state = 'open')
    AND NOT EXISTS (SELECT 1 FROM main.dispatch_contexts d WHERE d.id = ${row}.dispatch_id))`
}

export const REMOTE_WORKER_DOCK_ROWS_SQL = `FROM json_each(?) AS sessions
  CROSS JOIN main.remote_dispatches rd ON rd.creator_orca_session_id = sessions.value
  JOIN main.tasks t ON t.id = rd.task_id AND t.run_id = rd.run_id
  WHERE ${remoteWorkerDockCandidateSql('rd')}`
