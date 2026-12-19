import { z } from 'zod'
import type { OrchestrationDb } from '../db/orchestration-db'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  JOINED_WORKER_STATES,
  type JoinedWorker
} from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { secretMatchesHash } from './worker-join-secrets'
import { getJoinablePool } from '../db/hosts/joinable-pool-store'
import { poolMode } from '../../../../shared/orchestration/worker-join/pool-on-demand-settings'

const WorkerRow = lazyZodSchema(() =>
  z.object({
    environment_id: z.string(),
    tunnel_id: z.string(),
    name: z.string(),
    installation_id: z.string(),
    machine_key: z.string(),
    pool: z.string().nullable(),
    link_id: z.string(),
    credential_hash: z.string(),
    state: z.enum(JOINED_WORKER_STATES),
    joined_at: z.string(),
    retired_at: z.string().nullable()
  })
)
type WorkerRowValue = z.infer<typeof WorkerRow>

export type StoredJoinedWorker = Omit<JoinedWorker, 'connected'> & { tunnelId: string }

function stored(row: WorkerRowValue): StoredJoinedWorker {
  return {
    environmentId: row.environment_id,
    tunnelId: row.tunnel_id,
    name: row.name,
    installationId: row.installation_id,
    machineKey: row.machine_key,
    pool: row.pool,
    linkId: row.link_id,
    state: row.state,
    joinedAt: row.joined_at,
    retiredAt: row.retired_at
  }
}

export type NewJoinedWorker = Omit<StoredJoinedWorker, 'state' | 'joinedAt' | 'retiredAt'> & {
  credentialHash: string
}

export function insertJoinedWorker(db: OrchestrationDb, worker: NewJoinedWorker): void {
  db.db
    .prepare(
      `INSERT INTO joined_workers (environment_id, tunnel_id, name, installation_id, machine_key,
         pool, link_id, credential_hash, state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'joined')`
    )
    .run(
      worker.environmentId,
      worker.tunnelId,
      worker.name,
      worker.installationId,
      worker.machineKey,
      worker.pool,
      worker.linkId,
      worker.credentialHash
    )
}

export function listJoinedWorkers(db: OrchestrationDb): StoredJoinedWorker[] {
  return db.db
    .prepare('SELECT * FROM joined_workers ORDER BY joined_at DESC')
    .all()
    .map((row) => stored(WorkerRow.parse(row)))
}

export function getJoinedWorker(
  db: OrchestrationDb,
  environmentId: string
): StoredJoinedWorker | null {
  const row = db.db
    .prepare('SELECT * FROM joined_workers WHERE environment_id = ?')
    .get(environmentId)
  return row ? stored(WorkerRow.parse(row)) : null
}

/** The joined worker a tunnel resume names, if its credential matches and it is not retired. */
export function resumeJoinedWorker(
  db: OrchestrationDb,
  environmentId: string,
  credential: string
): StoredJoinedWorker | null {
  const row = db.db
    .prepare("SELECT * FROM joined_workers WHERE environment_id = ? AND state = 'joined'")
    .get(environmentId)
  if (!row) {
    return null
  }
  const parsed = WorkerRow.parse(row)
  return secretMatchesHash(credential, parsed.credential_hash) ? stored(parsed) : null
}

/** A retired installation never joins again (the owner removed it on purpose). */
export function isInstallationRetired(db: OrchestrationDb, installationId: string): boolean {
  return (
    db.db
      .prepare(
        "SELECT 1 FROM joined_workers WHERE installation_id = ? AND state = 'retired' LIMIT 1"
      )
      .get(installationId) !== undefined
  )
}

/** The live member this installation already is in the pool, if any. */
export function activeMemberByInstallation(
  db: OrchestrationDb,
  installationId: string
): StoredJoinedWorker | null {
  const row = db.db
    .prepare("SELECT * FROM joined_workers WHERE installation_id = ? AND state = 'joined'")
    .get(installationId)
  return row ? stored(WorkerRow.parse(row)) : null
}

/** Seats taken: members of the pool that joined and were not retired. */
export function countActiveMembers(db: OrchestrationDb, pool: string): number {
  const row = db.db
    .prepare("SELECT COUNT(*) AS n FROM joined_workers WHERE pool = ? AND state = 'joined'")
    .get(pool)
  return Number(row?.n ?? 0)
}

export function retireJoinedWorker(
  db: OrchestrationDb,
  environmentId: string,
  now = Date.now()
): boolean {
  const result = db.db
    .prepare(
      "UPDATE joined_workers SET state = 'retired', retired_at = ? WHERE environment_id = ? AND state = 'joined'"
    )
    .run(new Date(now).toISOString(), environmentId)
  return Number(result.changes) > 0
}

/** The owner's removal of a member whose row already went: its installation is marked retired
 *  all the same (a row that never resumes: no credential, retired). */
export function retireInstallationOf(
  db: OrchestrationDb,
  worker: StoredJoinedWorker,
  now = Date.now()
): void {
  if (
    retireJoinedWorker(db, worker.environmentId, now) ||
    getJoinedWorker(db, worker.environmentId)
  ) {
    return
  }
  db.db
    .prepare(
      `INSERT INTO joined_workers (environment_id, tunnel_id, name, installation_id, machine_key,
         pool, link_id, credential_hash, state, retired_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '', 'retired', ?)`
    )
    .run(
      worker.environmentId,
      worker.tunnelId,
      worker.name,
      worker.installationId,
      worker.machineKey,
      worker.pool,
      worker.linkId,
      new Date(now).toISOString()
    )
}

/** Whether the owner's removal retires this member's installation: always, except a pod of an
 *  on-demand pool, which joins only with its pool's one-time pod token. */
export function removalRetiresInstallation(
  db: OrchestrationDb,
  worker: StoredJoinedWorker | null
): boolean {
  if (worker === null) {
    return false
  }
  const pool = worker.pool === null ? null : getJoinablePool(db, worker.pool)
  return pool === null || poolMode(pool) !== 'on-demand'
}

/** A member that rejoined under a new pairing: its row goes, without marking the installation
 *  retired (only the owner's removal does that). Its old credential no longer resumes. */
export function forgetReplacedWorker(db: OrchestrationDb, environmentId: string): boolean {
  const result = db.db
    .prepare("DELETE FROM joined_workers WHERE environment_id = ? AND state = 'joined'")
    .run(environmentId)
  return Number(result.changes) > 0
}

export function activePoolMembers(db: OrchestrationDb, pool: string): StoredJoinedWorker[] {
  return listJoinedWorkers(db).filter((w) => w.pool === pool && w.state === 'joined')
}
