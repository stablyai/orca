import type { OrchestrationDb } from '../orchestration-db'

/** The credential gateway client certificate this coordinator last issued to each host, under its pairing. */
export const HOST_GATEWAY_CERT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS host_gateway_certs (
  environment_id    TEXT PRIMARY KEY,
  peer_fingerprint  TEXT NOT NULL,
  cert_fingerprint  TEXT,
  not_before        TEXT NOT NULL,
  not_after         TEXT NOT NULL,
  gateway_url         TEXT NOT NULL,
  issued_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
`

export type IssuedGatewayCert = {
  environmentId: string
  peerFingerprint: string
  certFingerprint: string
  notBefore: string
  notAfter: string
  gatewayUrl: string
}

export function getIssuedGatewayCert(
  db: OrchestrationDb,
  environmentId: string
): IssuedGatewayCert | null {
  const row = db.db
    .prepare('SELECT * FROM host_gateway_certs WHERE environment_id = ?')
    .get(environmentId)
  if (!row) {
    return null
  }
  const text = (key: string) => (typeof row[key] === 'string' ? row[key] : '')
  return {
    environmentId,
    peerFingerprint: text('peer_fingerprint'),
    certFingerprint: text('cert_fingerprint'),
    notBefore: text('not_before'),
    notAfter: text('not_after'),
    gatewayUrl: text('gateway_url')
  }
}

export function listIssuedGatewayCerts(db: OrchestrationDb): IssuedGatewayCert[] {
  return db.db
    .prepare('SELECT environment_id FROM host_gateway_certs')
    .all()
    .flatMap((row) =>
      typeof row.environment_id === 'string'
        ? (getIssuedGatewayCert(db, row.environment_id) ?? [])
        : []
    )
}

export function recordIssuedGatewayCert(db: OrchestrationDb, cert: IssuedGatewayCert): void {
  db.db
    .prepare(
      `INSERT INTO host_gateway_certs (environment_id, peer_fingerprint, cert_fingerprint, not_before, not_after, gateway_url)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(environment_id) DO UPDATE SET peer_fingerprint = excluded.peer_fingerprint,
         cert_fingerprint = excluded.cert_fingerprint,
         not_before = excluded.not_before, not_after = excluded.not_after,
         gateway_url = excluded.gateway_url,
         issued_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    )
    .run(
      cert.environmentId,
      cert.peerFingerprint,
      cert.certFingerprint,
      cert.notBefore,
      cert.notAfter,
      cert.gatewayUrl
    )
}

/** Forgets a host's certificate record (unjoin, left): it is not renewed again. */
export function forgetIssuedGatewayCert(db: OrchestrationDb, environmentId: string): void {
  db.db.prepare('DELETE FROM host_gateway_certs WHERE environment_id = ?').run(environmentId)
}

/** Whether this Orca ever issued a host gateway credential (a cert, or the lazily made launch table). */
export function mayHoldGatewayCredentials(db: OrchestrationDb, environmentId: string): boolean {
  return (
    db.db
      .prepare(
        "SELECT 1 FROM host_gateway_certs WHERE environment_id = ? UNION ALL SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'credential_gateway_launches' LIMIT 1"
      )
      .get(environmentId) !== undefined
  )
}
