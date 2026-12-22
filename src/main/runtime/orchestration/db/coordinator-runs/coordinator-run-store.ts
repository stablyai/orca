import type { CoordinatorStatus } from '../orchestration-records'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { everyColumnOf } from '../row-column-lists'

export type CoordinatorRun = {
  id: string
  spec: string
  work_id: string | null
  status: CoordinatorStatus
  coordinator_handle: string
  poll_interval_ms: number
  created_at: string
  completed_at: string | null
  scheduler_lost_at: string | null
  scheduler_owner: string | null
  scheduler_epoch: number
  scheduler_lease_until: string | null
  /** Whose Run it is (`DispatchStarter`), stamped when it was made; null from before. */
  starter_person: string | null
}

const COORDINATOR_RUN_COLUMN_LIST = everyColumnOf<CoordinatorRun>()([
  'id',
  'spec',
  'work_id',
  'status',
  'coordinator_handle',
  'poll_interval_ms',
  'created_at',
  'completed_at',
  'scheduler_lost_at',
  'scheduler_owner',
  'scheduler_epoch',
  'scheduler_lease_until',
  'starter_person'
])

export function createCoordinatorRun(
  this: OrchestrationDb,
  run: {
    spec: string
    coordinatorHandle: string
    pollIntervalMs?: number
    workId?: string
    /** Whose Run it is (`startingDispatchCreator`), stamped once; its Dispatches carry it. */
    starter?: string
  }
): CoordinatorRun {
  const id = generateId('run')
  this.db
    .prepare(
      "INSERT INTO coordinator_runs (id, spec, work_id, status, coordinator_handle, poll_interval_ms, starter_person) VALUES (?, ?, ?, 'running', ?, ?, ?)"
    )
    .run(
      id,
      run.spec,
      run.workId ?? null,
      run.coordinatorHandle,
      run.pollIntervalMs ?? 2000,
      run.starter ?? null
    )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COORDINATOR_RUN_COLUMN_LIST names every CoordinatorRun column.
  return this.db
    .prepare(`SELECT ${COORDINATOR_RUN_COLUMN_LIST} FROM coordinator_runs WHERE id = ?`)
    .get(id) as CoordinatorRun
}

export function getCoordinatorRun(this: OrchestrationDb, id: string): CoordinatorRun | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COORDINATOR_RUN_COLUMN_LIST names every CoordinatorRun column.
  return this.db
    .prepare(`SELECT ${COORDINATOR_RUN_COLUMN_LIST} FROM coordinator_runs WHERE id = ?`)
    .get(id) as CoordinatorRun | undefined
}

export function updateCoordinatorRun(
  this: OrchestrationDb,
  id: string,
  status: CoordinatorStatus
): CoordinatorRun | undefined {
  const completedAt =
    status === 'completed' || status === 'failed' ? new Date().toISOString() : null
  this.db
    .prepare(
      'UPDATE coordinator_runs SET status = ?, completed_at = COALESCE(?, completed_at) WHERE id = ?'
    )
    .run(status, completedAt, id)
  return this.getCoordinatorRun(id)
}

export function getActiveCoordinatorRun(this: OrchestrationDb): CoordinatorRun | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COORDINATOR_RUN_COLUMN_LIST names every CoordinatorRun column.
  return this.db
    .prepare(
      `SELECT ${COORDINATOR_RUN_COLUMN_LIST} FROM coordinator_runs WHERE status = 'running' ORDER BY created_at DESC LIMIT 1`
    )
    .get() as CoordinatorRun | undefined
}

/** Claims one scheduler lease. SQLite's conditional update makes recovery single-owner. */
export function claimCoordinatorRunScheduler(
  this: OrchestrationDb,
  runId: string,
  owner: string,
  now = Date.now(),
  leaseMs = 15_000
): CoordinatorRun | undefined {
  const nowIso = new Date(now).toISOString()
  const leaseUntil = new Date(now + leaseMs).toISOString()
  const result = this.db
    .prepare(
      `UPDATE coordinator_runs
       SET scheduler_owner = ?, scheduler_epoch = scheduler_epoch + 1,
           scheduler_lease_until = ?,
           scheduler_lost_at = CASE WHEN scheduler_owner IS NOT NULL AND scheduler_owner <> ? THEN ? ELSE scheduler_lost_at END
       WHERE id = ? AND status = 'running'
         AND (scheduler_owner IS NULL OR scheduler_owner = ? OR scheduler_lease_until IS NULL OR scheduler_lease_until <= ?)`
    )
    .run(owner, leaseUntil, owner, nowIso, runId, owner, nowIso)
  return result.changes === 1 ? this.getCoordinatorRun(runId) : undefined
}

export function renewCoordinatorRunScheduler(
  this: OrchestrationDb,
  runId: string,
  owner: string,
  now = Date.now(),
  leaseMs = 15_000
): boolean {
  const leaseUntil = new Date(now + leaseMs).toISOString()
  return (
    this.db
      .prepare(
        "UPDATE coordinator_runs SET scheduler_lease_until = ? WHERE id = ? AND status = 'running' AND scheduler_owner = ?"
      )
      .run(leaseUntil, runId, owner).changes === 1
  )
}

export function releaseCoordinatorRunScheduler(
  this: OrchestrationDb,
  runId: string,
  owner: string,
  lost = false
): void {
  this.db
    .prepare(
      "UPDATE coordinator_runs SET scheduler_owner = NULL, scheduler_lease_until = NULL, scheduler_lost_at = CASE WHEN ? THEN datetime('now') ELSE scheduler_lost_at END WHERE id = ? AND scheduler_owner = ?"
    )
    .run(lost ? 1 : 0, runId, owner)
}

export function getIdleTerminals(this: OrchestrationDb, excludeHandles: string[] = []): string[] {
  const active = this.db
    .prepare(
      "SELECT DISTINCT assignee_handle FROM dispatch_contexts WHERE status IN ('pending', 'dispatched')"
    )
    .all() as { assignee_handle: string }[]
  const busyHandles = new Set(active.map((r) => r.assignee_handle))
  for (const h of excludeHandles) {
    busyHandles.add(h)
  }
  const allHandles = this.db
    .prepare(
      // Why: alias the UNION column — otherwise the row shape depends on the first branch's column name.
      'SELECT DISTINCT to_handle AS handle FROM messages UNION SELECT DISTINCT from_handle FROM messages'
    )
    .all() as { handle: string }[]
  return [...new Set(allHandles.map((r) => r.handle))].filter((h) => !busyHandles.has(h))
}

export type CoordinatorRunStoreMethods = {
  createCoordinatorRun: typeof createCoordinatorRun
  getCoordinatorRun: typeof getCoordinatorRun
  updateCoordinatorRun: typeof updateCoordinatorRun
  getActiveCoordinatorRun: typeof getActiveCoordinatorRun
  claimCoordinatorRunScheduler: typeof claimCoordinatorRunScheduler
  renewCoordinatorRunScheduler: typeof renewCoordinatorRunScheduler
  releaseCoordinatorRunScheduler: typeof releaseCoordinatorRunScheduler
  getIdleTerminals: typeof getIdleTerminals
}

export function attachCoordinatorRunStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createCoordinatorRun,
    getCoordinatorRun,
    updateCoordinatorRun,
    getActiveCoordinatorRun,
    claimCoordinatorRunScheduler,
    renewCoordinatorRunScheduler,
    releaseCoordinatorRunScheduler,
    getIdleTerminals
  })
}
