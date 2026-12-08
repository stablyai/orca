import type { OrchestrationDb } from '../db/orchestration-db'
import { listActiveHostWork } from '../db/hosts/host-load'
import { listQueuedMoves } from '../db/fleet/queued-move-store'
import type { FleetHostWorker } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

// The same rows host load counts, with what a person needs to recognise each: never the spec.
const WORKER_SQL = `SELECT d.id AS dispatch_id, d.task_id AS task_id,
    COALESCE(t.display_name, t.task_title) AS title,
    r.agent AS agent, COALESCE(r.worker_state, d.status) AS status,
    COALESCE(d.dispatched_at, d.created_at) AS started_at
  FROM dispatch_contexts d
  LEFT JOIN tasks t ON t.id = d.task_id
  LEFT JOIN remote_dispatches r ON r.dispatch_id = d.id
  WHERE d.id = ?
  UNION ALL
  SELECT r.dispatch_id, r.task_id, COALESCE(t.display_name, t.task_title), r.agent,
    COALESCE(r.worker_state, r.status), r.created_at
  FROM remote_dispatches r
  LEFT JOIN tasks t ON t.id = r.task_id
  WHERE r.dispatch_id = ? AND r.dispatch_id NOT IN (SELECT id FROM dispatch_contexts)
  LIMIT 1`

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** The workers this coordinator runs on a host now (jobs are listed apart). */
export function listFleetHostWorkers(
  db: OrchestrationDb,
  environmentId: string
): FleetHostWorker[] {
  const statement = db.db.prepare(WORKER_SQL)
  const queued = new Map(listQueuedMoves(db).map((move) => [move.dispatchId, move]))
  return listActiveHostWork(db, environmentId).flatMap((work) => {
    if (!work.dispatchId) {
      return []
    }
    const row = statement.get(work.dispatchId, work.dispatchId)
    const move = queued.get(work.dispatchId)
    return [
      {
        dispatchId: work.dispatchId,
        taskId: text(row?.task_id),
        title: text(row?.title),
        agent: text(row?.agent),
        status: work.unconfirmed ? 'starting' : text(row?.status),
        startedAt: text(row?.started_at),
        queuedMove: move
          ? {
              to: move.to,
              toName: move.toName,
              requestedAt: move.requestedAt,
              startedAt: move.startedAt,
              warning: move.warning
            }
          : null
      }
    ]
  })
}
