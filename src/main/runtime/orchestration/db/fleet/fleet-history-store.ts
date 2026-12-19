import type { OrchestrationDb } from '../orchestration-db'
import { ABANDONED_HERE } from '../remote-owned/remote-dispatch-records'
import { COORDINATOR_HOST_ID } from '../../../../../shared/orchestration/hosts/host-registry-contract'
import type {
  FleetHistoryPod,
  FleetHistoryWork,
  FleetPodChange,
  FleetWorkOutcome
} from '../../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'

// Stamps come as datetime('now') or ISO text: julianday reads both, strftime answers ISO.
const ISO = (column: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${column})`
const LOCAL_END =
  'COALESCE(d.completed_at, w.updated_at, t.completed_at, d.dispatched_at, d.created_at)'
const AGENT = `CASE WHEN json_valid(w.start_options) THEN COALESCE(
  json_extract(w.start_options, '$.launch.effective.agent'), json_extract(w.start_options, '$.agent')) END`

// Settled Dispatches this Orca made: on this computer, or federated to a paired host.
const LOCAL_SQL = `SELECT d.id AS dispatch_id, d.task_id AS task_id,
    COALESCE(t.display_name, t.task_title) AS title, ${AGENT} AS agent,
    f.environment_id AS environment_id, f.environment_name AS environment_name,
    ${ISO('COALESCE(d.dispatched_at, d.created_at)')} AS started_at, ${ISO(LOCAL_END)} AS ended_at,
    d.status AS status, w.state AS worker_state, d.last_failure AS last_failure,
    w.worktree_id AS worktree_id, 0 AS abandoned_here
  FROM dispatch_contexts d
  LEFT JOIN tasks t ON t.id = d.task_id
  LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
  LEFT JOIN federated_dispatches f ON f.dispatch_id = d.id
  WHERE d.status NOT IN ('pending', 'dispatched') AND julianday(${LOCAL_END}) >= julianday(?1)
  ORDER BY julianday(${LOCAL_END}) DESC LIMIT ?2`

// Settled Dispatches a paired server owns for this Orca (the negation of host-load's active test).
const REMOTE_SQL = `SELECT r.dispatch_id AS dispatch_id, r.task_id AS task_id,
    COALESCE(t.display_name, t.task_title) AS title, r.agent AS agent,
    r.environment_id AS environment_id, NULL AS environment_name,
    ${ISO('r.created_at')} AS started_at, ${ISO('r.updated_at')} AS ended_at,
    r.status AS status, r.worker_state AS worker_state, r.last_failure AS last_failure,
    r.worktree_id AS worktree_id, r.task_settled_here = ${ABANDONED_HERE} AS abandoned_here
  FROM remote_dispatches r
  LEFT JOIN tasks t ON t.id = r.task_id
  WHERE r.dispatch_id NOT IN (SELECT id FROM dispatch_contexts)
    AND NOT (r.task_settled_here = 0 AND (CASE WHEN r.worker_state IS NULL
      THEN r.status IN ('pending', 'dispatched')
      ELSE r.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned') END))
    AND julianday(r.updated_at) >= julianday(?1)
  ORDER BY julianday(r.updated_at) DESC LIMIT ?2`

const MOVED_SQL = `SELECT json_extract(details, '$.fromDispatchId') AS dispatch_id FROM fleet_events
  WHERE kind IN ('worker_moved', 'worker_resumed') AND json_valid(details)
    AND json_extract(details, '$.fromDispatchId') IS NOT NULL`

// Which pool and pod a host was, also after the pod left: live members, joined pods, the log.
const POOL_HOSTS_SQL = `SELECT environment_id, pool, instance_id AS name FROM host_pool_members
    WHERE environment_id IS NOT NULL
  UNION ALL SELECT environment_id, pool, name FROM joined_workers WHERE pool IS NOT NULL
  UNION ALL SELECT environment_id, pool, json_extract(details, '$.name') FROM fleet_events
    WHERE pool IS NOT NULL AND environment_id IS NOT NULL AND json_valid(details)`

const POD_KINDS: Record<string, FleetPodChange> = {
  pool_member_created: 'created',
  pool_member_removed: 'deleted',
  pool_member_failed: 'failed',
  pool_member_suspended: 'suspended',
  pool_member_resumed: 'resumed'
}

const PODS_SQL = `SELECT id, at, kind, pool, json_extract(details, '$.name') AS name,
    json_extract(details, '$.reason') AS reason
  FROM fleet_events
  WHERE kind IN (${Object.keys(POD_KINDS)
    .map((kind) => `'${kind}'`)
    .join(', ')}) AND pool IS NOT NULL AND julianday(at) >= julianday(?1)
  ORDER BY id DESC LIMIT ?2`

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** stopped/abandoned before failed: a stop is asked for, not a failure of the work. */
export function workOutcome(row: {
  status: string | null
  workerState: string | null
  lastFailure: string | null
  moved: boolean
  /** Abandoned here while its server could not answer (e.g. fenced when its host was removed). */
  abandonedHere?: boolean
}): FleetWorkOutcome {
  if (row.moved) {
    return 'moved'
  }
  const stopped = ['stopped', 'abandoned', 'stop_unknown']
  if (
    row.abandonedHere ||
    stopped.includes(row.workerState ?? '') ||
    stopped.includes(row.lastFailure ?? '')
  ) {
    return 'stopped'
  }
  if (row.status === 'completed' || row.workerState === 'succeeded') {
    return 'done'
  }
  return 'failed'
}

type PoolHost = { pool: string; name: string | null }

function poolHosts(db: OrchestrationDb): Map<string, PoolHost> {
  const hosts = new Map<string, PoolHost>()
  for (const row of db.db.prepare(POOL_HOSTS_SQL).all()) {
    const environmentId = text(row.environment_id)
    const pool = text(row.pool)
    if (environmentId && pool && !hosts.has(environmentId)) {
      hosts.set(environmentId, { pool, name: text(row.name) })
    }
  }
  return hosts
}

/** Finished work since `since` (ISO), newest first, at most `limit` rows; names are left to the caller. */
export function listFleetHistoryWork(
  db: OrchestrationDb,
  since: string,
  limit: number
): { work: FleetHistoryWork[]; truncated: boolean } {
  const moved = new Set(
    db.db
      .prepare(MOVED_SQL)
      .all()
      .flatMap((row) => text(row.dispatch_id) ?? [])
  )
  const pools = poolHosts(db)
  const rows = [
    ...db.db.prepare(LOCAL_SQL).all(since, limit + 1),
    ...db.db.prepare(REMOTE_SQL).all(since, limit + 1)
  ]
  const work = rows.flatMap((row): FleetHistoryWork[] => {
    const dispatchId = text(row.dispatch_id)
    if (!dispatchId) {
      return []
    }
    const environmentId = text(row.environment_id) ?? COORDINATOR_HOST_ID
    const pool = pools.get(environmentId)
    return [
      {
        dispatchId,
        taskId: text(row.task_id),
        title: text(row.title),
        agent: text(row.agent),
        place: {
          environmentId,
          name: text(row.environment_name) ?? pool?.name ?? null,
          pool: pool?.pool ?? null
        },
        startedAt: text(row.started_at),
        endedAt: text(row.ended_at),
        outcome: workOutcome({
          status: text(row.status),
          workerState: text(row.worker_state),
          lastFailure: text(row.last_failure),
          moved: moved.has(dispatchId),
          abandonedHere: row.abandoned_here === 1
        }),
        openable: text(row.worktree_id) !== null
      }
    ]
  })
  work.sort((a, b) => Date.parse(b.endedAt ?? '') - Date.parse(a.endedAt ?? ''))
  return { work: work.slice(0, limit), truncated: work.length > limit }
}

/** Pods pools made, removed, suspended or resumed since `since`, newest first. */
export function listFleetHistoryPods(
  db: OrchestrationDb,
  since: string,
  limit: number
): FleetHistoryPod[] {
  return db.db
    .prepare(PODS_SQL)
    .all(since, limit)
    .flatMap((row): FleetHistoryPod[] => {
      const change = POD_KINDS[text(row.kind) ?? '']
      const pool = text(row.pool)
      const at = text(row.at)
      if (!change || !pool || !at || typeof row.id !== 'number') {
        return []
      }
      return [{ id: row.id, at, pool, pod: text(row.name), change, reason: text(row.reason) }]
    })
}
