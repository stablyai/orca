import { z } from 'zod'
import type { OrchestrationDb } from '../orchestration-db'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type {
  FleetDrainWorkerState,
  FleetHostDrain
} from '../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

/** A host the owner is draining: placement sends it nothing new until the owner undrains it.
 *  Kept across restarts; per-worker rows say how far each move got. */
export const HOST_DRAIN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS host_drains (
  environment_id   TEXT PRIMARY KEY,
  started_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS host_drain_workers (
  environment_id   TEXT NOT NULL,
  dispatch_id      TEXT NOT NULL,
  state            TEXT NOT NULL,
  reason           TEXT,
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (environment_id, dispatch_id)
);
`

const DRAIN_WORKER_STATES = ['waiting_for_turn', 'moving', 'moved', 'failed'] as const

const DrainRow = lazyZodSchema(() =>
  z.object({
    environment_id: z.string(),
    started_at: z.string()
  })
)
const WorkerRow = lazyZodSchema(() =>
  z.object({
    environment_id: z.string(),
    dispatch_id: z.string(),
    state: z.enum(DRAIN_WORKER_STATES),
    reason: z.string().nullable()
  })
)

/** Starts a drain; true when it was not draining yet (a drain already running keeps its start). */
export function startHostDrain(db: OrchestrationDb, environmentId: string): boolean {
  const result = db.db
    .prepare('INSERT INTO host_drains (environment_id) VALUES (?) ON CONFLICT DO NOTHING')
    .run(environmentId)
  return Number(result.changes) > 0
}

/** Ends a drain (undrain); false when the host was not draining. */
export function endHostDrain(db: OrchestrationDb, environmentId: string): boolean {
  db.db.prepare('DELETE FROM host_drain_workers WHERE environment_id = ?').run(environmentId)
  const result = db.db
    .prepare('DELETE FROM host_drains WHERE environment_id = ?')
    .run(environmentId)
  return Number(result.changes) > 0
}

export function setDrainWorker(
  db: OrchestrationDb,
  environmentId: string,
  dispatchId: string,
  state: FleetDrainWorkerState,
  reason: string | null = null
): void {
  db.db
    .prepare(
      `INSERT INTO host_drain_workers (environment_id, dispatch_id, state, reason)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(environment_id, dispatch_id) DO UPDATE SET state = excluded.state,
         reason = excluded.reason, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    )
    .run(environmentId, dispatchId, state, reason)
}

/** Every host being drained, with its per-worker progress. */
export function listHostDrains(db: OrchestrationDb): Map<string, FleetHostDrain> {
  const drains = new Map<string, FleetHostDrain>()
  for (const value of db.db.prepare('SELECT * FROM host_drains').all()) {
    const row = DrainRow.safeParse(value)
    if (row.success) {
      drains.set(row.data.environment_id, {
        since: row.data.started_at,
        workers: []
      })
    }
  }
  const rows = db.db
    .prepare('SELECT * FROM host_drain_workers ORDER BY environment_id, dispatch_id')
    .all()
  for (const value of rows) {
    const row = WorkerRow.safeParse(value)
    const drain = row.success ? drains.get(row.data.environment_id) : undefined
    if (row.success && drain) {
      drain.workers.push({
        dispatchId: row.data.dispatch_id,
        state: row.data.state,
        reason: row.data.reason
      })
    }
  }
  return drains
}

/** Hosts placement must skip: one cheap read per listing. */
export function drainingHostIds(db: OrchestrationDb): Set<string> {
  const ids = new Set<string>()
  for (const value of db.db.prepare('SELECT environment_id FROM host_drains').all()) {
    const id = z.object({ environment_id: z.string() }).safeParse(value)
    if (id.success) {
      ids.add(id.data.environment_id)
    }
  }
  return ids
}
