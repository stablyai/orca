import {
  WORKER_DOCK_UNKNOWN_MS,
  WORKER_DOCK_UNVERIFIED_READY_MS
} from '#shared/orchestration/dock/worker-dock-expiry'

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

const active = `main.remote_dispatches rd INDEXED BY idx_remote_dispatches_active_creator_session
  JOIN main.tasks t ON t.id = rd.task_id AND t.run_id = rd.run_id
  WHERE rd.creator_orca_session_id = sessions.value AND ${remoteWorkerDockCandidateSql('rd')}`

export const REMOTE_WORKER_DOCK_ROWS_SQL = `FROM json_each(?) AS sessions CROSS JOIN ${active}`

// A clock ahead on the paired server cannot extend the local expiry window.
const progress = `unixepoch(rd.progress_updated_at, 'subsec')`
export const remoteDockProgressMs = `CASE WHEN ${progress} <= unixepoch('now', 'subsec')
  THEN round(${progress} * 1000) ELSE 0 END`

// Apply before LIMIT so an old row cannot hide a recent sibling.
export const remoteDockCurrentSql = `CASE
  WHEN rd.worker_state IN ('start_unknown', 'stop_unknown') THEN
    unixepoch(rd.updated_at, 'subsec') > unixepoch('now', 'subsec') - ${WORKER_DOCK_UNKNOWN_MS / 1000}
  WHEN rd.worker_state IN ('starting', 'stopping') OR rd.status = 'pending' THEN 1
  ELSE max(coalesce(unixepoch(rd.updated_at, 'subsec'), 0) * 1000, ${remoteDockProgressMs})
    > unixepoch('now', 'subsec') * 1000 - ${WORKER_DOCK_UNVERIFIED_READY_MS} END`

// Each changed session needs at most one committed Dispatch to wake the closed dock.
export const REMOTE_WORKER_DOCK_SOURCES_SQL = `SELECT sessions.value AS creator_orca_session_id,
  (SELECT rd.dispatch_id FROM ${active} AND ${remoteDockCurrentSql} LIMIT 1) AS id FROM json_each(?) AS sessions`
