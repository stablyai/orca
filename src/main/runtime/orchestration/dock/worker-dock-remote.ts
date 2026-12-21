import { WorkerDockEntry } from '../../../../shared/orchestration/dock/worker-dock'
import type { OrchestrationDb } from '../db/orchestration-db'
import { epoch } from './worker-dock-row-values'
import { workerDockSourceSessions } from './worker-dock-source'

/** A paired server's attempts have a lifecycle here but no local worker pane or owner actions. */
export function readRemoteWorkerDockRows(
  db: OrchestrationDb,
  source: string
): Map<string, WorkerDockEntry> {
  const rows = db.db
    .prepare(`
    SELECT rd.dispatch_id, rd.environment_id, rd.agent, rd.last_failure,
      rd.created_at, rd.updated_at, rd.progress_note, rd.progress_updated_at,
      COALESCE(t.display_name, rd.agent, 'Worker') AS name, COALESCE(t.task_title, t.spec) AS title,
      CASE rd.worker_state
        WHEN 'starting' THEN 'starting'
        WHEN 'stopping' THEN 'stopping'
        WHEN 'start_unknown' THEN 'unavailable'
        WHEN 'stop_unknown' THEN 'unavailable'
        ELSE CASE WHEN rd.status = 'pending' THEN 'starting' ELSE 'running' END
      END AS state
    FROM json_each(?) AS sessions
    CROSS JOIN remote_dispatches rd ON rd.creator_orca_session_id = sessions.value
    JOIN remote_run_links link ON link.conversation_id = rd.conversation_id
    JOIN tasks t ON t.id = rd.task_id AND t.run_id = rd.run_id
    WHERE NOT EXISTS (SELECT 1 FROM dispatch_contexts d WHERE d.id = rd.dispatch_id)
      AND link.state = 'open' AND rd.status IN ('pending', 'dispatched')
      AND rd.task_settled_here = 0
      AND (rd.worker_state IS NULL OR rd.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned'))
  `)
    .all(JSON.stringify(workerDockSourceSessions(source)))

  return new Map(
    rows.map((row) => {
      const entry = WorkerDockEntry.parse({
        id: JSON.stringify([row.environment_id, source, 'worker', row.dispatch_id]),
        dispatchId: row.dispatch_id,
        source,
        name: row.name,
        title: row.title,
        agent: row.agent,
        model: null,
        state: row.state,
        changedAt: epoch(row.updated_at),
        startedAt: epoch(row.created_at),
        reason: row.last_failure,
        progressNote: row.progress_note || undefined,
        progressUpdatedAt: epoch(row.progress_updated_at) ?? undefined,
        settlement: null,
        resultId: null,
        stoppable: false,
        ownerActionsAvailable: false
      })
      return [entry.id, entry]
    })
  )
}
