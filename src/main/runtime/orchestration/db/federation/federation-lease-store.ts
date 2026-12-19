import type { OrchestrationDb } from '../orchestration-db'
import type {
  FederationDispatchKind,
  FederationDispatchLease,
  FederationDispatchLeaseState,
  FederationLeaseEvidence,
  FederationLeaseResolution,
  FederationLostReason,
  FederationAwayReason,
  FederationServerCondition,
  FederationServerLease,
  FederationServerLeaseState
} from '../../../../../shared/orchestration/federation/federation-lease-contract'

/** Coordinator-held leases on paired servers and the work they run. Created with the tables on open,
 *  so no version step is needed; timestamps are ISO strings. */
export const FEDERATION_LEASE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS federation_server_leases (
  environment_id    TEXT PRIMARY KEY,
  environment_name  TEXT,
  state             TEXT NOT NULL CHECK(state IN ('live', 'suspect', 'away', 'left', 'lost')),
  runtime_id        TEXT,
  host_incarnation  TEXT,
  last_seen_at      TEXT,
  suspect_since     TEXT,
  lost_at           TEXT,
  lost_reason       TEXT,
  condition         TEXT,
  away_since        TEXT,
  away_reason       TEXT,
  away_expected     INTEGER NOT NULL DEFAULT 0,
  wake_holds        TEXT,
  gateway_paused    INTEGER NOT NULL DEFAULT 0,
  evidence          TEXT
);
CREATE TABLE IF NOT EXISTS federation_dispatch_leases (
  dispatch_id       TEXT PRIMARY KEY,
  environment_id    TEXT NOT NULL,
  kind              TEXT NOT NULL CHECK(kind IN ('federated', 'remote_owned')),
  state             TEXT NOT NULL CHECK(state IN ('live', 'suspect', 'restarted', 'lost')),
  runtime_id        TEXT,
  host_incarnation  TEXT,
  last_seen_at      TEXT,
  changed_at        TEXT NOT NULL,
  reason            TEXT,
  resolution        TEXT,
  evidence          TEXT
);
CREATE INDEX IF NOT EXISTS idx_federation_dispatch_leases_environment
  ON federation_dispatch_leases(environment_id);
`

type ServerLeaseRow = {
  environment_id: string
  environment_name: string | null
  state: string
  runtime_id: string | null
  host_incarnation: string | null
  last_seen_at: string | null
  suspect_since: string | null
  lost_at: string | null
  lost_reason: string | null
  condition: string | null
  away_since: string | null
  away_reason: string | null
  away_expected: number
  wake_holds: string | null
  gateway_paused: number
  evidence: string | null
}

type DispatchLeaseRow = {
  dispatch_id: string
  environment_id: string
  kind: string
  state: string
  runtime_id: string | null
  host_incarnation: string | null
  last_seen_at: string | null
  changed_at: string
  reason: string | null
  resolution: string | null
  evidence: string | null
}

/** Facts about a dispatch the lease does not own: read from the dispatch tables at list time. */
export type LeasedDispatchFacts = {
  dispatchId: string
  environmentId: string
  environmentName: string | null
  kind: FederationDispatchKind
  runId: string | null
  taskId: string | null
  conversationId: string | null
  worktreeId: string | null
  agent: string | null
  /** The server identity it was started on; a different one answering means the server was replaced. */
  peerFingerprint: string | null
  /** When the dispatch record was made (SQLite UTC, second precision); its lease row may come later. */
  createdAt?: string | null
}

function parseJson<T>(value: string | null): T | null {
  if (!value) {
    return null
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only this store writes these columns, from the same types.
    return JSON.parse(value) as T
  } catch {
    return null
  }
}

function toServerLease(row: ServerLeaseRow): FederationServerLease {
  return {
    environmentId: row.environment_id,
    environmentName: row.environment_name,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CHECK constraint bounds state.
    state: row.state as FederationServerLeaseState,
    runtimeId: row.runtime_id,
    hostIncarnation: row.host_incarnation,
    lastSeenAt: row.last_seen_at,
    suspectSince: row.suspect_since,
    lostAt: row.lost_at,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written only from FederationLostReason.
    lostReason: row.lost_reason as FederationLostReason | null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written only from FederationServerCondition.
    condition: row.condition as FederationServerCondition | null,
    awaySince: row.away_since,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written only from FederationAwayReason.
    awayReason: row.away_reason as FederationAwayReason | null,
    awayExpected: row.away_expected === 1,
    wakeHolds: parseJson<FederationServerLease['wakeHolds']>(row.wake_holds) ?? [],
    gatewayPaused: row.gateway_paused === 1,
    evidence: parseJson<FederationLeaseEvidence>(row.evidence)
  }
}

export function readServerLease(
  db: OrchestrationDb,
  environmentId: string
): FederationServerLease | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns its row shape.
  const row = db.db
    .prepare('SELECT * FROM federation_server_leases WHERE environment_id = ?')
    .get(environmentId) as ServerLeaseRow | undefined
  return row ? toServerLease(row) : null
}

export function listServerLeases(db: OrchestrationDb): FederationServerLease[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns its row shape.
  const rows = db.db
    .prepare('SELECT * FROM federation_server_leases ORDER BY environment_id')
    .all() as ServerLeaseRow[]
  return rows.map(toServerLease)
}

/** A retired host's lease goes with its pairing; its work's history keeps its own rows. */
export function deleteServerLease(db: OrchestrationDb, environmentId: string): void {
  db.db.prepare('DELETE FROM federation_server_leases WHERE environment_id = ?').run(environmentId)
}

export function writeServerLease(db: OrchestrationDb, lease: FederationServerLease): void {
  db.db
    .prepare(
      `INSERT INTO federation_server_leases
         (environment_id, environment_name, state, runtime_id, host_incarnation, last_seen_at, suspect_since, lost_at, lost_reason, condition, away_since, away_reason, away_expected, wake_holds, gateway_paused, evidence)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(environment_id) DO UPDATE SET
         environment_name = excluded.environment_name, state = excluded.state,
         runtime_id = excluded.runtime_id, host_incarnation = excluded.host_incarnation,
         last_seen_at = excluded.last_seen_at, suspect_since = excluded.suspect_since, lost_at = excluded.lost_at,
         lost_reason = excluded.lost_reason, condition = excluded.condition,
         away_since = excluded.away_since, away_reason = excluded.away_reason,
         away_expected = excluded.away_expected, wake_holds = excluded.wake_holds,
         gateway_paused = excluded.gateway_paused, evidence = excluded.evidence`
    )
    .run(
      lease.environmentId,
      lease.environmentName,
      lease.state,
      lease.runtimeId,
      lease.hostIncarnation,
      lease.lastSeenAt,
      lease.suspectSince,
      lease.lostAt,
      lease.lostReason,
      lease.condition,
      lease.awaySince,
      lease.awayReason,
      lease.awayExpected ? 1 : 0,
      lease.wakeHolds.length > 0 ? JSON.stringify(lease.wakeHolds) : null,
      lease.gatewayPaused ? 1 : 0,
      lease.evidence ? JSON.stringify(lease.evidence) : null
    )
}

export type StoredDispatchLease = {
  dispatchId: string
  environmentId: string
  kind: FederationDispatchKind
  state: FederationDispatchLeaseState
  runtimeId: string | null
  hostIncarnation: string | null
  lastSeenAt: string | null
  changedAt: string
  reason: FederationDispatchLease['reason']
  resolution: FederationLeaseResolution | null
  evidence: FederationLeaseEvidence | null
}

function toStoredDispatchLease(row: DispatchLeaseRow): StoredDispatchLease {
  return {
    dispatchId: row.dispatch_id,
    environmentId: row.environment_id,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CHECK constraint bounds kind.
    kind: row.kind as FederationDispatchKind,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CHECK constraint bounds state.
    state: row.state as FederationDispatchLeaseState,
    runtimeId: row.runtime_id,
    hostIncarnation: row.host_incarnation,
    lastSeenAt: row.last_seen_at,
    changedAt: row.changed_at,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written only from the reason union.
    reason: row.reason as FederationDispatchLease['reason'],
    resolution: parseJson<FederationLeaseResolution>(row.resolution),
    evidence: parseJson<FederationLeaseEvidence>(row.evidence)
  }
}

export function readDispatchLease(
  db: OrchestrationDb,
  dispatchId: string
): StoredDispatchLease | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns its row shape.
  const row = db.db
    .prepare('SELECT * FROM federation_dispatch_leases WHERE dispatch_id = ?')
    .get(dispatchId) as DispatchLeaseRow | undefined
  return row ? toStoredDispatchLease(row) : null
}

export function listDispatchLeases(db: OrchestrationDb): StoredDispatchLease[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns its row shape.
  const rows = db.db
    .prepare('SELECT * FROM federation_dispatch_leases ORDER BY rowid')
    .all() as DispatchLeaseRow[]
  return rows.map(toStoredDispatchLease)
}

/** Writes state, never the resolution: that is set only by resolveDispatchLease's compare-and-set. */
export function writeDispatchLease(db: OrchestrationDb, lease: StoredDispatchLease): void {
  db.db
    .prepare(
      `INSERT INTO federation_dispatch_leases
         (dispatch_id, environment_id, kind, state, runtime_id, host_incarnation, last_seen_at, changed_at, reason, evidence)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(dispatch_id) DO UPDATE SET
         environment_id = excluded.environment_id, kind = excluded.kind, state = excluded.state,
         runtime_id = excluded.runtime_id, host_incarnation = excluded.host_incarnation,
         last_seen_at = excluded.last_seen_at, changed_at = excluded.changed_at, reason = excluded.reason, evidence = excluded.evidence`
    )
    .run(
      lease.dispatchId,
      lease.environmentId,
      lease.kind,
      lease.state,
      lease.runtimeId,
      lease.hostIncarnation,
      lease.lastSeenAt,
      lease.changedAt,
      lease.reason,
      lease.evidence ? JSON.stringify(lease.evidence) : null
    )
}

/** One statement, so of two callers racing to resolve a dispatch exactly one wins. Only an unresolved
 *  lease can be taken; a moving one only by the operation that holds it, and only to settle it. */
export function resolveDispatchLease(
  db: OrchestrationDb,
  dispatchId: string,
  resolution: FederationLeaseResolution,
  movingOperationId?: string
): boolean {
  const statement =
    movingOperationId === undefined
      ? db.db.prepare(
          `UPDATE federation_dispatch_leases SET resolution = ?
            WHERE dispatch_id = ? AND resolution IS NULL`
        )
      : db.db.prepare(
          `UPDATE federation_dispatch_leases SET resolution = ?
            WHERE dispatch_id = ? AND ? != 'moving'
              AND json_extract(resolution, '$.kind') = 'moving'
              AND json_extract(resolution, '$.operationId') = ?`
        )
  const result =
    movingOperationId === undefined
      ? statement.run(JSON.stringify(resolution), dispatchId)
      : statement.run(JSON.stringify(resolution), dispatchId, resolution.kind, movingOperationId)
  return result.changes === 1
}

/** After a resume the lease watches again, unresolved. Only a restart resumed in place goes back to
 *  live; a lost one stays lost as stamped, else the next probe reads it as work started after the loss. */
export function reopenDispatchLease(db: OrchestrationDb, dispatchId: string, now: string): void {
  db.db
    .prepare(
      `UPDATE federation_dispatch_leases SET resolution = NULL,
         state = CASE WHEN state = 'restarted' THEN 'live' ELSE state END,
         reason = CASE WHEN state = 'restarted' THEN NULL ELSE reason END,
         changed_at = CASE WHEN state = 'restarted' THEN ? ELSE changed_at END
        WHERE dispatch_id = ?`
    )
    .run(now, dispatchId)
}

/** A dispatch the monitor has not seen yet still gets a row, so a move can be marked before any probe. */
export function ensureDispatchLease(
  db: OrchestrationDb,
  facts: Pick<LeasedDispatchFacts, 'dispatchId' | 'environmentId' | 'kind'>,
  now: string
): void {
  db.db
    .prepare(
      `INSERT OR IGNORE INTO federation_dispatch_leases
         (dispatch_id, environment_id, kind, state, changed_at) VALUES (?, ?, ?, 'live', ?)`
    )
    .run(facts.dispatchId, facts.environmentId, facts.kind, now)
}

export function forgetDispatchLeases(db: OrchestrationDb, dispatchIds: readonly string[]): void {
  const statement = db.db.prepare('DELETE FROM federation_dispatch_leases WHERE dispatch_id = ?')
  for (const dispatchId of dispatchIds) {
    statement.run(dispatchId)
  }
}
