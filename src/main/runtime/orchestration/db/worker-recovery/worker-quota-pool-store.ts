import type Database from '../../../../sqlite/sync-database'
import {
  isPoolExhaustedAt,
  type WorkerQuotaPoolRecord
} from '#shared/orchestration/workers/worker-quota-recovery'

export const WORKER_QUOTA_POOLS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS worker_quota_pools (
  scope_id           TEXT NOT NULL,
  pool_id            TEXT NOT NULL,
  state              TEXT NOT NULL CHECK(state IN ('available', 'exhausted')),
  exhausted_at       TEXT,
  resets_at          TEXT,
  resets_at_ms       INTEGER,
  source_dispatch_id TEXT,
  source_agent       TEXT,
  source_model       TEXT,
  reason             TEXT,
  reactivated_at     TEXT,
  updated_at         TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (scope_id, pool_id)
);
CREATE INDEX IF NOT EXISTS idx_worker_quota_pools_scope_state
  ON worker_quota_pools(scope_id, state);
`

type QuotaPoolRow = {
  scope_id: string
  pool_id: string
  state: 'available' | 'exhausted'
  exhausted_at: string | null
  resets_at: string | null
  resets_at_ms: number | null
  source_dispatch_id: string | null
  source_agent: string | null
  source_model: string | null
  reason: string | null
  reactivated_at: string | null
}

function rowToRecord(row: QuotaPoolRow, now: number): WorkerQuotaPoolRecord {
  const resetsAtMs =
    typeof row.resets_at_ms === 'number' && Number.isFinite(row.resets_at_ms)
      ? row.resets_at_ms
      : undefined
  const exhausted = isPoolExhaustedAt({ state: row.state, resetsAtMs }, now)
  if (!exhausted && row.state === 'exhausted') {
    return {
      scopeId: row.scope_id,
      poolId: row.pool_id,
      state: 'available',
      ...(row.resets_at ? { resetsAt: row.resets_at } : {}),
      ...(resetsAtMs !== undefined ? { resetsAtMs } : {}),
      ...(row.reactivated_at ? { reactivatedAt: row.reactivated_at } : {})
    }
  }
  return {
    scopeId: row.scope_id,
    poolId: row.pool_id,
    state: exhausted ? 'exhausted' : 'available',
    ...(row.exhausted_at ? { exhaustedAt: row.exhausted_at } : {}),
    ...(row.resets_at ? { resetsAt: row.resets_at } : {}),
    ...(resetsAtMs !== undefined ? { resetsAtMs } : {}),
    ...(row.source_dispatch_id ? { sourceDispatchId: row.source_dispatch_id } : {}),
    ...(row.source_agent ? { sourceAgent: row.source_agent } : {}),
    ...(row.source_model ? { sourceModel: row.source_model } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.reactivated_at ? { reactivatedAt: row.reactivated_at } : {})
  }
}

export class WorkerQuotaPoolStore {
  constructor(private readonly db: Database.Database) {}

  markExhausted(input: {
    scopeId: string
    poolId: string
    now: number
    resetsAtMs?: number
    sourceDispatchId?: string
    sourceAgent?: string
    sourceModel?: string
    reason?: string
  }): WorkerQuotaPoolRecord {
    const exhaustedAt = new Date(input.now).toISOString()
    const resetsAtMs =
      input.resetsAtMs !== undefined && Number.isFinite(input.resetsAtMs) && input.resetsAtMs > 0
        ? Math.floor(input.resetsAtMs)
        : null
    const resetsAt = resetsAtMs !== null ? new Date(resetsAtMs).toISOString() : null
    this.db
      .prepare(
        `INSERT INTO worker_quota_pools (
           scope_id, pool_id, state, exhausted_at, resets_at, resets_at_ms,
           source_dispatch_id, source_agent, source_model, reason, reactivated_at, updated_at
         ) VALUES (?, ?, 'exhausted', ?, ?, ?, ?, ?, ?, ?, NULL, datetime('now'))
         ON CONFLICT(scope_id, pool_id) DO UPDATE SET
           state = 'exhausted',
           exhausted_at = excluded.exhausted_at,
           resets_at = excluded.resets_at,
           resets_at_ms = excluded.resets_at_ms,
           source_dispatch_id = excluded.source_dispatch_id,
           source_agent = excluded.source_agent,
           source_model = excluded.source_model,
           reason = excluded.reason,
           reactivated_at = NULL,
           updated_at = datetime('now')`
      )
      .run(
        input.scopeId,
        input.poolId,
        exhaustedAt,
        resetsAt,
        resetsAtMs,
        input.sourceDispatchId ?? null,
        input.sourceAgent ?? null,
        input.sourceModel ?? null,
        input.reason ?? null
      )
    return this.getPool(input.scopeId, input.poolId, input.now)!
  }

  getPool(scopeId: string, poolId: string, now = Date.now()): WorkerQuotaPoolRecord | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches QuotaPoolRow.
    const row = this.db
      .prepare(
        `SELECT scope_id, pool_id, state, exhausted_at, resets_at, resets_at_ms,
                source_dispatch_id, source_agent, source_model, reason, reactivated_at
           FROM worker_quota_pools
          WHERE scope_id = ? AND pool_id = ?`
      )
      .get(scopeId, poolId) as QuotaPoolRow | undefined
    if (!row) {
      return null
    }
    const record = rowToRecord(row, now)
    if (row.state === 'exhausted' && record.state === 'available') {
      this.db
        .prepare(
          `UPDATE worker_quota_pools
              SET state = 'available', updated_at = datetime('now')
            WHERE scope_id = ? AND pool_id = ? AND state = 'exhausted'`
        )
        .run(scopeId, poolId)
    }
    return record
  }

  listPools(scopeId: string, now = Date.now()): WorkerQuotaPoolRecord[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches QuotaPoolRow.
    const rows = this.db
      .prepare(
        `SELECT scope_id, pool_id, state, exhausted_at, resets_at, resets_at_ms,
                source_dispatch_id, source_agent, source_model, reason, reactivated_at
           FROM worker_quota_pools
          WHERE scope_id = ?
          ORDER BY pool_id ASC`
      )
      .all(scopeId) as QuotaPoolRow[]
    const records: WorkerQuotaPoolRecord[] = []
    for (const row of rows) {
      const record = rowToRecord(row, now)
      if (row.state === 'exhausted' && record.state === 'available') {
        this.db
          .prepare(
            `UPDATE worker_quota_pools
                SET state = 'available', updated_at = datetime('now')
              WHERE scope_id = ? AND pool_id = ? AND state = 'exhausted'`
          )
          .run(scopeId, row.pool_id)
      }
      records.push(record)
    }
    return records
  }

  listPoolsMap(scopeId: string, now = Date.now()): Map<string, WorkerQuotaPoolRecord> {
    return new Map(this.listPools(scopeId, now).map((record) => [record.poolId, record]))
  }

  isPoolExhausted(scopeId: string, poolId: string, now = Date.now()): boolean {
    const pool = this.getPool(scopeId, poolId, now)
    return isPoolExhaustedAt(pool ?? undefined, now)
  }

  reactivatePool(scopeId: string, poolId: string, now = Date.now()): WorkerQuotaPoolRecord {
    const reactivatedAt = new Date(now).toISOString()
    this.db
      .prepare(
        `INSERT INTO worker_quota_pools (
           scope_id, pool_id, state, exhausted_at, resets_at, resets_at_ms,
           source_dispatch_id, source_agent, source_model, reason, reactivated_at, updated_at
         ) VALUES (?, ?, 'available', NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, datetime('now'))
         ON CONFLICT(scope_id, pool_id) DO UPDATE SET
           state = 'available',
           exhausted_at = NULL,
           resets_at = NULL,
           resets_at_ms = NULL,
           source_dispatch_id = NULL,
           source_agent = NULL,
           source_model = NULL,
           reason = NULL,
           reactivated_at = excluded.reactivated_at,
           updated_at = datetime('now')`
      )
      .run(scopeId, poolId, reactivatedAt)
    return this.getPool(scopeId, poolId, now)!
  }
}
