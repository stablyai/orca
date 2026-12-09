// Workers a paired server owns (worker-start --on, placed there): this Orca keeps only its record
// of them in remote_dispatches, never a worker_dispatches row, so worker_dock_facts never sees them.
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  WorkerDockEntry,
  type WorkerDockSnapshot
} from '../../../../shared/orchestration/dock/worker-dock'
import { buildOrchestrationTaskDisplayMetadata } from '../../../../shared/orchestration/orchestration-task-display'
import { epoch } from './worker-dock-row-values'
import { workerDockWhereField } from './worker-dock-placement'
import { workerDockSourceOfSession } from './worker-dock-source'

const ACTIVE_SQL = `SELECT r.dispatch_id, r.status, r.worker_state, r.agent, r.stop_owed,
  r.progress_note, r.progress_updated_at, r.created_at, r.updated_at,
  t.spec, t.task_title, t.display_name, l.state AS link_state, l.server_name AS where_name,
  (SELECT CASE WHEN json_valid(h.labels) THEN json_extract(h.labels, '$.pool') END
    FROM host_registry h WHERE h.environment_id = r.environment_id) AS where_pool_name,
  (EXISTS(SELECT 1 FROM host_pool_members m WHERE m.environment_id = r.environment_id)
    OR EXISTS(SELECT 1 FROM host_registry h WHERE h.environment_id = r.environment_id
      AND h.host_class = 'ephemeral')) AS where_pool
  FROM remote_dispatches r
  LEFT JOIN tasks t ON t.id = r.task_id
  LEFT JOIN remote_run_links l ON l.conversation_id = r.conversation_id
  WHERE r.creator_orca_session_id = ? AND r.status IN ('pending', 'dispatched')
    AND r.task_settled_here = 0
    AND (r.worker_state IS NULL OR r.worker_state IN ('starting', 'ready', 'stopping'))`

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null

function state(row: Record<string, unknown>): WorkerDockEntry['state'] {
  // A re-made pairing stops the server reporting here, so its last state proves nothing.
  if (row.link_state === 'closed') {
    return 'unavailable'
  }
  if (row.stop_owed === 1 || row.worker_state === 'stopping') {
    return 'stopping'
  }
  return row.worker_state === 'ready' ? 'running' : 'starting'
}

/** The source's live server-owned workers as dock rows, keyed by Dispatch. */
export function readRemoteOwnedDockRows(
  db: OrchestrationDb,
  source: string
): Map<string, WorkerDockEntry> {
  const rows = new Map<string, WorkerDockEntry>()
  for (const row of db.db.prepare(ACTIVE_SQL).all(source)) {
    const dispatchId = String(row.dispatch_id)
    const display = buildOrchestrationTaskDisplayMetadata({
      spec: text(row.spec) ?? '',
      taskTitle: text(row.task_title),
      displayName: text(row.display_name)
    })
    const agent = text(row.agent)
    const progressNote = text(row.progress_note)
    rows.set(
      dispatchId,
      WorkerDockEntry.parse({
        id: JSON.stringify(['remote', source, 'worker', dispatchId]),
        dispatchId,
        source,
        name: text(row.display_name) ?? agent ?? 'Worker',
        title: display.taskTitle || display.displayName || dispatchId,
        ...(agent ? { agent } : {}),
        model: null,
        state: state(row),
        changedAt: epoch(row.updated_at),
        startedAt: epoch(row.created_at),
        reason: null,
        ...(progressNote
          ? {
              progressNote,
              progressUpdatedAt: epoch(row.progress_updated_at) ?? undefined
            }
          : {}),
        settlement: null,
        resultId: null,
        stoppable: false,
        // Stop and move go through the server's own route, not the dock's owner actions.
        ownerActionsAvailable: false,
        ...workerDockWhereField({ ...row, remote: 1 })
      })
    )
  }
  return rows
}

export function remoteOwnedDockIdentities(
  rows: ReadonlyMap<string, WorkerDockEntry>
): WorkerDockSnapshot['identities'] {
  return [...rows.values()].map((row) => ({
    id: row.id,
    dispatchId: row.dispatchId,
    state: row.state,
    changedAt: row.changedAt,
    ownerActionsAvailable: row.ownerActionsAvailable,
    settlement: row.settlement,
    hasModel: false
  }))
}

/** Re-reads the docks of the chats whose server-owned workers' records were written. Called from
 *  inside the write's trigger, so it reads nothing and acts once the writes are done. */
export function remoteOwnedDockNotice(db: OrchestrationDb): (sessionId: string) => void {
  let pending: Set<string> | null = null
  return (sessionId) => {
    if (pending) {
      pending.add(sessionId)
      return
    }
    const sessions = new Set([sessionId])
    pending = sessions
    queueMicrotask(() => {
      pending = null
      for (const session of sessions) {
        db.workerDockSources.invalidate(workerDockSourceOfSession(session))
      }
      db.crewChanges.notify(new Set(['topology']))
    })
  }
}
