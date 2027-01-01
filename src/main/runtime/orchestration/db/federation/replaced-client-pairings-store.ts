// Which pairing each paired computer re-paired to, as it told this Orca; kept across restarts, so
// mail on an older pairing's conversation is never queued where nothing pulls it.
import type { OrchestrationDb } from '../orchestration-db'

export const REPLACED_CLIENT_PAIRINGS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS replaced_client_pairings (
  installation_id        TEXT NOT NULL,
  pairing_fingerprint    TEXT NOT NULL,
  replaced_by            TEXT NOT NULL,
  PRIMARY KEY (installation_id, pairing_fingerprint)
);
`

const REPLACED_BY_SQL =
  'SELECT replaced_by FROM replaced_client_pairings WHERE installation_id = ? AND pairing_fingerprint = ?'

export function recordReplacedClientPairing(
  db: OrchestrationDb,
  pairing: { installationId: string; fingerprint: string; replacedBy: string }
): void {
  db.db
    .prepare(
      `INSERT INTO replaced_client_pairings (installation_id, pairing_fingerprint, replaced_by)
       VALUES (?, ?, ?)
       ON CONFLICT(installation_id, pairing_fingerprint) DO UPDATE SET replaced_by = excluded.replaced_by`
    )
    .run(pairing.installationId, pairing.fingerprint, pairing.replacedBy)
}

/** Whether an earlier re-pair led to this pairing, so conversations of an older one follow it. */
export function replacedAnotherClientPairing(
  db: OrchestrationDb,
  installationId: string,
  fingerprint: string
): boolean {
  return (
    db.db
      .prepare(
        'SELECT 1 FROM replaced_client_pairings WHERE installation_id = ? AND replaced_by = ? LIMIT 1'
      )
      .get(installationId, fingerprint) !== undefined
  )
}

/** A computer pulling under a pairing still has it, whatever a copy sharing its installation id said. */
export function forgetReplacedClientPairing(
  db: OrchestrationDb,
  installationId: string,
  fingerprint: string
): void {
  // Read first: this runs on every pull, and almost none has a row to delete.
  if (db.db.prepare(REPLACED_BY_SQL).get(installationId, fingerprint)) {
    db.db
      .prepare(
        'DELETE FROM replaced_client_pairings WHERE installation_id = ? AND pairing_fingerprint = ?'
      )
      .run(installationId, fingerprint)
  }
}

/** The newest pairing that replaced this one, through every re-pair since; itself when none did. */
export function latestClientPairing(
  db: OrchestrationDb,
  installationId: string,
  fingerprint: string
): string {
  const replacedBy = db.db.prepare(REPLACED_BY_SQL)
  const seen = new Set<string>()
  let current = fingerprint
  while (!seen.has(current)) {
    seen.add(current)
    const next = replacedBy.get(installationId, current)
    if (!next) {
      return current
    }
    current = String(next.replaced_by)
  }
  return current
}
