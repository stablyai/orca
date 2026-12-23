import {
  WorkerDockEntry,
  WORKER_DOCK_UNKNOWN_MS,
  WORKER_DOCK_UNVERIFIED_READY_MS
} from '../../../../shared/orchestration/dock/worker-dock'
import type { OrchestrationDb } from '../db/orchestration-db'
import { REMOTE_WORKER_DOCK_ROWS_SQL } from '../db/remote-owned/remote-worker-dock-candidate'
import { epoch } from './worker-dock-row-values'
import { workerDockSourceSessions } from './worker-dock-source'

/** A paired server's attempts have a lifecycle here but no local worker pane or owner actions. */
export function readRemoteWorkerDockRows(db: OrchestrationDb, source: string, currentAt?: number) {
  const rows = db.db
    .prepare(`
    SELECT rd.dispatch_id, rd.environment_id, rd.agent, rd.last_failure,
      rd.created_at, rd.updated_at, rd.progress_note, rd.progress_updated_at,
      COALESCE(t.display_name, rd.agent, 'Worker') AS name, COALESCE(t.task_title, t.spec) AS title,
      rd.worker_state, CASE rd.worker_state
        WHEN 'starting' THEN 'starting'
        WHEN 'stopping' THEN 'stopping'
        WHEN 'start_unknown' THEN 'unavailable'
        WHEN 'stop_unknown' THEN 'unavailable'
        ELSE CASE WHEN rd.status = 'pending' THEN 'starting' ELSE 'unavailable' END
      END AS state
    ${REMOTE_WORKER_DOCK_ROWS_SQL}
  `)
    .all(JSON.stringify(workerDockSourceSessions(source)))

  const entries = new Map<string, WorkerDockEntry>()
  let nextExpiry: number | undefined
  for (const row of rows) {
    const changedAt = epoch(row.updated_at)
    const progressAt = epoch(row.progress_updated_at)
    if (currentAt !== undefined && row.state === 'unavailable') {
      const unknown = row.worker_state === 'start_unknown' || row.worker_state === 'stop_unknown'
      const expires = unknown
        ? (changedAt ?? 0) + WORKER_DOCK_UNKNOWN_MS
        : Math.max(changedAt ?? 0, progressAt ?? 0) + WORKER_DOCK_UNVERIFIED_READY_MS
      if (expires <= currentAt) {
        continue
      }
      nextExpiry = Math.min(nextExpiry ?? expires, expires)
    }
    const entry = WorkerDockEntry.parse({
      id: JSON.stringify([row.environment_id, source, 'worker', row.dispatch_id]),
      dispatchId: row.dispatch_id,
      source,
      name: row.name,
      title: row.title,
      agent: row.agent,
      model: null,
      state: row.state,
      changedAt,
      startedAt: epoch(row.created_at),
      reason: row.last_failure,
      progressNote: row.progress_note || undefined,
      progressUpdatedAt: progressAt ?? undefined,
      settlement: null,
      resultId: null,
      stoppable: false,
      ownerActionsAvailable: false
    })
    entries.set(entry.id, entry)
  }
  return { entries, nextExpiry }
}
