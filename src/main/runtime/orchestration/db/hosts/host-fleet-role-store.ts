import { z } from 'zod'
import type { OrchestrationDb } from '../orchestration-db'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'

/** Paired servers the owner turned into fleet workers. No row: a remote host only, so pairings
 *  made before this table existed take no placed work. Bound to the pairing like trust. */
export const HOST_FLEET_ROLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS host_fleet_roles (
  environment_id   TEXT PRIMARY KEY,
  role             TEXT NOT NULL CHECK(role IN ('worker', 'stopping')),
  peer_fingerprint TEXT,
  -- 1 when leaving the fleet started the host's drain: only then does settling end it.
  drain_owned      INTEGER NOT NULL DEFAULT 0,
  set_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
`

export type StoredFleetRole = 'worker' | 'stopping'

export type StoredRole = { role: StoredFleetRole; drainOwned: boolean }

const RoleRow = lazyZodSchema(() =>
  z.object({
    environment_id: z.string(),
    role: z.enum(['worker', 'stopping']),
    peer_fingerprint: z.string().nullable(),
    drain_owned: z.number()
  })
)

/** The owner's role for the host under this pairing; another pairing behind the ID gets none. */
export function readFleetRoles(
  db: OrchestrationDb,
  fingerprints: ReadonlyMap<string, string | null>
): Map<string, StoredRole> {
  const roles = new Map<string, StoredRole>()
  for (const value of db.db.prepare('SELECT * FROM host_fleet_roles').all()) {
    const row = RoleRow.safeParse(value)
    if (!row.success || !fingerprints.has(row.data.environment_id)) {
      continue
    }
    // A role binds to a known pairing only: no fingerprint never matches.
    const current = fingerprints.get(row.data.environment_id)
    if (current != null && current === row.data.peer_fingerprint) {
      roles.set(row.data.environment_id, {
        role: row.data.role,
        drainOwned: row.data.drain_owned === 1
      })
    }
  }
  return roles
}

export function writeFleetRole(
  db: OrchestrationDb,
  environmentId: string,
  role: StoredFleetRole,
  peerFingerprint: string | null,
  drainOwned = false
): void {
  db.db
    .prepare(
      `INSERT INTO host_fleet_roles (environment_id, role, peer_fingerprint, drain_owned)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(environment_id) DO UPDATE SET role = excluded.role,
         peer_fingerprint = excluded.peer_fingerprint, drain_owned = excluded.drain_owned,
         set_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    )
    .run(environmentId, role, peerFingerprint, drainOwned ? 1 : 0)
}

/** The host is a remote host only again; false when it had no role. */
export function clearFleetRole(db: OrchestrationDb, environmentId: string): boolean {
  const result = db.db
    .prepare('DELETE FROM host_fleet_roles WHERE environment_id = ?')
    .run(environmentId)
  return Number(result.changes) > 0
}
