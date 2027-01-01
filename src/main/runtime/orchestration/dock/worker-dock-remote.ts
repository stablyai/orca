import { WorkerDockEntry } from '#shared/orchestration/dock/worker-dock'
import { epoch } from './worker-dock-row-values'

export const pairedWorkerDockRosterSql = `
    SELECT NULL, rd.dispatch_id,
      CASE rd.worker_state
        WHEN 'starting' THEN 'starting'
        WHEN 'stopping' THEN 'stopping'
        WHEN 'start_unknown' THEN 'unavailable'
        WHEN 'stop_unknown' THEN 'unavailable'
        ELSE CASE WHEN rd.status = 'pending' THEN 'starting' ELSE 'running' END
      END,
      NULL, NULL, 0, 0, 'paired-server',
      rd.environment_id, rd.agent, rd.last_failure, rd.created_at, rd.updated_at,
      rd.progress_note, rd.progress_updated_at,
      COALESCE(t.display_name, rd.agent, 'Worker'), COALESCE(t.task_title, t.spec)
    FROM json_each(?) AS sessions
    CROSS JOIN remote_dispatches rd ON rd.creator_orca_session_id = sessions.value
    JOIN remote_run_links link ON link.conversation_id = rd.conversation_id
    JOIN tasks t ON t.id = rd.task_id AND t.run_id = rd.run_id
    WHERE link.state = 'open' AND rd.status IN ('pending', 'dispatched')
      AND rd.task_settled_here = 0
      AND (rd.worker_state IS NULL OR rd.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned'))
`

export function projectPairedWorkerDockRow(
  row: Record<string, unknown>,
  source: string
): WorkerDockEntry {
  return WorkerDockEntry.parse({
    id: JSON.stringify([row.environment_id, source, 'worker', row.dispatchId]),
    dispatchId: row.dispatchId,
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
}
