import type { OrchestrationDb } from '../orchestration-db'
import { noteHostStateWritten } from './host-state-observers'
import type { WorkWeight } from '#shared/orchestration/hosts/host-registry-contract'
import type { PlacementExplanation } from '#shared/orchestration/hosts/host-placement-explain'
import {
  DEFAULT_RESOURCE_POLICY,
  type HostResourcePolicy,
  type WorkNeeds
} from '#shared/orchestration/hosts/host-resources-contract'

/** What each placed start declared it needs (so running work counts by its needs, not as one), why
 *  placement chose its host, and the owner's per-host reserve and disk floor. */
export const HOST_WORK_NEEDS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS host_work_needs (
  request_key      TEXT PRIMARY KEY,
  environment_id   TEXT NOT NULL,
  weight           TEXT NOT NULL,
  profile          TEXT NOT NULL,
  ram_mib          INTEGER NOT NULL,
  disk_mib         INTEGER NOT NULL,
  cpu              REAL NOT NULL,
  -- Set once the start answered; links the needs to the work it became.
  dispatch_id      TEXT,
  job_id           TEXT,
  -- The placement's reasons (JSON PlacementExplanation), shown by worker-show and host-list.
  explanation      TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_host_work_needs_env ON host_work_needs(environment_id);
CREATE INDEX IF NOT EXISTS idx_host_work_needs_dispatch ON host_work_needs(dispatch_id);
-- Every project key a start counts under (its --repo as named, and the checkout it is linked to).
CREATE TABLE IF NOT EXISTS host_work_projects (
  request_key      TEXT NOT NULL,
  project_key      TEXT NOT NULL,
  PRIMARY KEY (request_key, project_key)
);
CREATE INDEX IF NOT EXISTS idx_host_work_projects_key ON host_work_projects(project_key);
-- The owner's cap on how many workers one project runs at once, on every host and pool together.
CREATE TABLE IF NOT EXISTS project_worker_limits (
  project_key      TEXT PRIMARY KEY,
  max_workers      INTEGER NOT NULL,
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS host_resource_policy (
  environment_id   TEXT PRIMARY KEY,
  ram_reserve_mib  INTEGER,
  disk_floor_mib   INTEGER,
  worker_ram_mib   INTEGER,
  worker_cpu       REAL,
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
`

const NEEDS_KEEP_DAYS = 30

export type RecordedNeeds = {
  environmentId: string
  weight: WorkWeight
  needs: WorkNeeds
  projectKeys?: readonly string[]
}

/** Records the needs of a placed start under its request key; a retry keeps the first record. */
export function recordWorkNeeds(
  db: OrchestrationDb,
  requestKey: string,
  recorded: RecordedNeeds,
  explanation: unknown
): void {
  // Synchronous statements with no await between them: nothing else writes in between.
  // A worker still running after that long keeps its needs.
  db.db
    .prepare(
      `DELETE FROM host_work_needs WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
         AND (dispatch_id IS NULL OR dispatch_id NOT IN (
           SELECT dispatch_id FROM remote_dispatches WHERE task_settled_here = 0
           UNION SELECT id FROM dispatch_contexts WHERE status IN ('pending', 'dispatched')))`
    )
    .run(`-${NEEDS_KEEP_DAYS} days`)
  db.db
    .prepare(
      'DELETE FROM host_work_projects WHERE request_key NOT IN (SELECT request_key FROM host_work_needs)'
    )
    .run()
  const { needs } = recorded
  db.db
    .prepare(
      `INSERT INTO host_work_needs
         (request_key, environment_id, weight, profile, ram_mib, disk_mib, cpu, explanation)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
    )
    .run(
      requestKey,
      recorded.environmentId,
      recorded.weight,
      needs.profile,
      needs.ramMib,
      needs.diskMib,
      needs.cpu,
      explanation === undefined ? null : JSON.stringify(explanation)
    )
  for (const projectKey of recorded.projectKeys ?? []) {
    db.db
      .prepare(
        'INSERT INTO host_work_projects (request_key, project_key) VALUES (?, ?) ON CONFLICT DO NOTHING'
      )
      .run(requestKey, projectKey)
  }
  noteHostStateWritten(recorded.environmentId)
}

/** Links recorded needs to the Dispatch or job the start became. */
export function linkWorkNeeds(
  db: OrchestrationDb,
  requestKey: string,
  link: { dispatchId?: string; jobId?: string }
): void {
  db.db
    .prepare(
      `UPDATE host_work_needs SET dispatch_id = COALESCE(?, dispatch_id), job_id = COALESCE(?, job_id)
        WHERE request_key = ?`
    )
    .run(link.dispatchId ?? null, link.jobId ?? null, requestKey)
}

/** The placement explanation recorded for a Dispatch, if it was placed by selector. */
export function readDispatchPlacement(
  db: OrchestrationDb,
  dispatchId: string
): PlacementExplanation | null {
  const row = db.db
    .prepare(
      `SELECT explanation FROM host_work_needs WHERE dispatch_id = ?
        ORDER BY created_at DESC LIMIT 1`
    )
    .get(dispatchId)
  if (typeof row?.explanation !== 'string') {
    return null
  }
  try {
    const explanation: PlacementExplanation = JSON.parse(row.explanation)
    return explanation
  } catch {
    return null
  }
}

/** One recorded start's needs on a host, and when it was placed. */
export type RecordedWorkNeeds = {
  requestKey: string
  dispatchId: string | null
  ramMib: number
  diskMib: number
  cpu: number
  placedAt: string
}

/** Every start's recorded needs on a host; which still run is listActiveHostWork's to say. */
export function listRecordedNeeds(db: OrchestrationDb, environmentId: string): RecordedWorkNeeds[] {
  return db.db
    .prepare(
      `SELECT request_key, dispatch_id, ram_mib, disk_mib, cpu, created_at FROM host_work_needs
        WHERE environment_id = ?`
    )
    .all(environmentId)
    .flatMap((row) =>
      typeof row.request_key === 'string' &&
      typeof row.ram_mib === 'number' &&
      typeof row.disk_mib === 'number'
        ? [
            {
              requestKey: row.request_key,
              dispatchId: typeof row.dispatch_id === 'string' ? row.dispatch_id : null,
              ramMib: row.ram_mib,
              diskMib: row.disk_mib,
              cpu: typeof row.cpu === 'number' ? row.cpu : 0,
              placedAt: typeof row.created_at === 'string' ? row.created_at : ''
            }
          ]
        : []
    )
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

export function readResourcePolicy(db: OrchestrationDb, environmentId: string): HostResourcePolicy {
  const row = db.db
    .prepare(
      `SELECT ram_reserve_mib, disk_floor_mib, worker_ram_mib, worker_cpu FROM host_resource_policy
        WHERE environment_id = ?`
    )
    .get(environmentId)
  if (!row) {
    return DEFAULT_RESOURCE_POLICY
  }
  return {
    ramReserveMib: numberOrNull(row.ram_reserve_mib),
    diskFloorMib: numberOrNull(row.disk_floor_mib),
    workerRamMib: numberOrNull(row.worker_ram_mib),
    workerCpu: numberOrNull(row.worker_cpu)
  }
}

export function writeResourcePolicy(
  db: OrchestrationDb,
  environmentId: string,
  policy: HostResourcePolicy
): void {
  db.db
    .prepare(
      `INSERT INTO host_resource_policy
         (environment_id, ram_reserve_mib, disk_floor_mib, worker_ram_mib, worker_cpu)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(environment_id) DO UPDATE SET
         ram_reserve_mib = excluded.ram_reserve_mib, disk_floor_mib = excluded.disk_floor_mib,
         worker_ram_mib = excluded.worker_ram_mib, worker_cpu = excluded.worker_cpu,
         updated_at = datetime('now')`
    )
    .run(
      environmentId,
      policy.ramReserveMib,
      policy.diskFloorMib,
      policy.workerRamMib,
      policy.workerCpu
    )
}

/** Starts recorded under a project, with the host each went to. */
export function listProjectNeeds(
  db: OrchestrationDb,
  projectKey: string
): { environmentId: string; requestKey: string; dispatchId: string | null }[] {
  return db.db
    .prepare(
      `SELECT n.environment_id, n.request_key, n.dispatch_id FROM host_work_needs n
         JOIN host_work_projects p ON p.request_key = n.request_key WHERE p.project_key = ?`
    )
    .all(projectKey)
    .flatMap((row) =>
      typeof row.environment_id === 'string' && typeof row.request_key === 'string'
        ? [
            {
              environmentId: row.environment_id,
              requestKey: row.request_key,
              dispatchId: typeof row.dispatch_id === 'string' ? row.dispatch_id : null
            }
          ]
        : []
    )
}

export function readProjectLimit(db: OrchestrationDb, projectKey: string): number | null {
  const row = db.db
    .prepare('SELECT max_workers FROM project_worker_limits WHERE project_key = ?')
    .get(projectKey)
  return typeof row?.max_workers === 'number' ? row.max_workers : null
}

export function listProjectLimits(
  db: OrchestrationDb
): { projectKey: string; maxWorkers: number }[] {
  return db.db
    .prepare('SELECT project_key, max_workers FROM project_worker_limits ORDER BY project_key')
    .all()
    .flatMap((row) =>
      typeof row.project_key === 'string' && typeof row.max_workers === 'number'
        ? [{ projectKey: row.project_key, maxWorkers: row.max_workers }]
        : []
    )
}

/** Sets the project's limit; null removes it. */
export function writeProjectLimit(
  db: OrchestrationDb,
  projectKey: string,
  maxWorkers: number | null
): void {
  if (maxWorkers === null) {
    db.db.prepare('DELETE FROM project_worker_limits WHERE project_key = ?').run(projectKey)
    return
  }
  db.db
    .prepare(
      `INSERT INTO project_worker_limits (project_key, max_workers) VALUES (?, ?)
       ON CONFLICT(project_key) DO UPDATE SET max_workers = excluded.max_workers,
         updated_at = datetime('now')`
    )
    .run(projectKey, maxWorkers)
}
