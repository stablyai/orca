import type { OrchestrationDb } from '../orchestration-db'

/** Which host a start with a request ID was placed on, under which pairing, so its retry goes to
 *  the same host and never to whatever answers under that ID after a re-pair. */
export const HOST_PLACEMENT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS host_placements (
  request_key        TEXT PRIMARY KEY,
  environment_id     TEXT NOT NULL,
  peer_fingerprint   TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
`

export type HostPlacementPin = { environmentId: string; peerFingerprint: string | null }

const PLACEMENT_KEEP_DAYS = 7

function rowOf(row: Record<string, unknown> | undefined): HostPlacementPin | null {
  return row && typeof row.environment_id === 'string'
    ? {
        environmentId: row.environment_id,
        peerFingerprint: typeof row.peer_fingerprint === 'string' ? row.peer_fingerprint : null
      }
    : null
}

export function findHostPlacement(
  db: OrchestrationDb,
  requestKey: string
): HostPlacementPin | null {
  return rowOf(
    db.db
      .prepare('SELECT environment_id, peer_fingerprint FROM host_placements WHERE request_key = ?')
      .get(requestKey)
  )
}

/** Records where this request goes, or returns where an earlier try of it went; first write wins. */
export function claimHostPlacement(
  db: OrchestrationDb,
  requestKey: string,
  pin: HostPlacementPin
): HostPlacementPin {
  // Synchronous statements with no await between them: nothing else writes in between.
  db.db
    .prepare(`DELETE FROM host_placements WHERE created_at < datetime('now', ?)`)
    .run(`-${PLACEMENT_KEEP_DAYS} days`)
  db.db
    .prepare(
      `INSERT INTO host_placements (request_key, environment_id, peer_fingerprint)
       VALUES (?, ?, ?) ON CONFLICT DO NOTHING`
    )
    .run(requestKey, pin.environmentId, pin.peerFingerprint)
  return findHostPlacement(db, requestKey) ?? pin
}
