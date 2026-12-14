import type { OrchestrationDb } from '../db/orchestration-db'
import { listActiveHostWork, type ActiveHostWork } from '../db/hosts/host-load'
import { listQueuedMoves } from '../db/fleet/queued-move-store'
import { workerTaskTitle } from '../workers/identity/worker-identity'
import { deriveActivity, type ActivityRuntime } from '../dock/worker-dock-activity'
import type { WorkerDockEntry } from '../../../../shared/orchestration/dock/worker-dock'
import type {
  FleetHostWorker,
  FleetWorkerActivity
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

// The same rows host load counts, with what a person needs to recognise each: its Task title, never the whole spec.
const WORKER_SQL = `SELECT d.id AS dispatch_id, d.task_id AS task_id,
    t.spec, t.task_title, t.display_name,
    r.agent AS agent, COALESCE(r.worker_state, d.status) AS status,
    COALESCE(d.dispatched_at, d.created_at) AS started_at,
    d.status AS dispatch_status, d.assignee_handle AS assignee_handle,
    d.assignee_pane_key AS assignee_pane_key, d.process_incarnation AS process_incarnation
  FROM dispatch_contexts d
  LEFT JOIN tasks t ON t.id = d.task_id
  LEFT JOIN remote_dispatches r ON r.dispatch_id = d.id
  WHERE d.id = ?
  UNION ALL
  SELECT r.dispatch_id, r.task_id, t.spec, t.task_title, t.display_name, r.agent,
    COALESCE(r.worker_state, r.status), r.created_at, NULL, NULL, NULL, NULL
  FROM remote_dispatches r
  LEFT JOIN tasks t ON t.id = r.task_id
  WHERE r.dispatch_id = ? AND r.dispatch_id NOT IN (SELECT id FROM dispatch_contexts)
  LIMIT 1`

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

const ACTIVITY_OF_DOCK_STATE: Partial<Record<WorkerDockEntry['state'], FleetWorkerActivity>> = {
  running: 'working',
  idle: 'idle',
  coordinator: 'waiting',
  unexpected: 'stopped'
}

/** The workers this coordinator runs on a host now (jobs are listed apart). With `activity`, each
 *  ready worker of this coordinator also says whether it works, waits or idles, read as the worker
 *  dock reads it (its session's or pane's status), so structured workers without a terminal show too. */
export function listFleetHostWorkers(
  db: OrchestrationDb,
  environmentId: string,
  activity?: ActivityRuntime
): FleetHostWorker[] {
  const statement = db.db.prepare(WORKER_SQL)
  const queued = new Map(listQueuedMoves(db).map((move) => [move.dispatchId, move]))
  const listed = listActiveHostWork(db, environmentId).flatMap((work) => {
    const row = work.dispatchId ? statement.get(work.dispatchId, work.dispatchId) : undefined
    return work.dispatchId ? [{ work, dispatchId: work.dispatchId, row }] : []
  })
  const ready = listed.flatMap(({ dispatchId, row, work }) =>
    !work.unconfirmed && row?.dispatch_status === 'dispatched' ? [{ ...row, id: dispatchId }] : []
  )
  const derived =
    activity && ready.length > 0
      ? deriveActivity(db, activity, ready, undefined, undefined, Date.now()).next
      : null
  return listed.map(({ work, dispatchId, row }) => {
    const move = queued.get(dispatchId)
    const state = derived?.get(dispatchId)?.state
    return {
      ...workerView(work, dispatchId, row, move),
      ...(state ? { activity: ACTIVITY_OF_DOCK_STATE[state] ?? null } : {})
    }
  })
}

function workerView(
  work: ActiveHostWork,
  dispatchId: string,
  row: Record<string, unknown> | undefined,
  move: ReturnType<typeof listQueuedMoves>[number] | undefined
): FleetHostWorker {
  return {
    dispatchId,
    taskId: text(row?.task_id),
    title: workerTaskTitle(row),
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
}
