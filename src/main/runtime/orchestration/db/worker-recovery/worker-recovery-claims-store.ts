import type Database from '../../../../sqlite/sync-database'
import type {
  WorkerExhaustedPoolSummary,
  WorkerSuccessorSummary
} from '#shared/orchestration/workers/worker-quota-recovery'

export const WORKER_QUOTA_RECOVERIES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS worker_quota_recoveries (
  event_key             TEXT PRIMARY KEY,
  task_id               TEXT NOT NULL,
  dispatch_id           TEXT NOT NULL,
  scope_id              TEXT NOT NULL,
  runtime_epoch         TEXT NOT NULL,
  status                TEXT NOT NULL CHECK(status IN (
    'claiming', 'resumed', 'paused_uncertain', 'paused_no_candidate', 'superseded'
  )),
  exhausted_pool_json   TEXT,
  successor_json        TEXT,
  successor_dispatch_id TEXT,
  pause_reason          TEXT,
  checkpoint_revision   INTEGER,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_quota_recoveries_active_claim
  ON worker_quota_recoveries(task_id)
  WHERE status = 'claiming';
CREATE INDEX IF NOT EXISTS idx_worker_quota_recoveries_task
  ON worker_quota_recoveries(task_id, created_at DESC);
`

export type WorkerRecoveryClaimStatus =
  | 'claiming'
  | 'resumed'
  | 'paused_uncertain'
  | 'paused_no_candidate'
  | 'superseded'

export type WorkerRecoveryRecord = {
  eventKey: string
  taskId: string
  dispatchId: string
  scopeId: string
  runtimeEpoch: string
  status: WorkerRecoveryClaimStatus
  exhaustedPool?: WorkerExhaustedPoolSummary
  successor?: WorkerSuccessorSummary
  successorDispatchId?: string
  pauseReason?: string
  checkpointRevision?: number
  createdAt: string
  updatedAt: string
}

type RecoveryRow = {
  event_key: string
  task_id: string
  dispatch_id: string
  scope_id: string
  runtime_epoch: string
  status: WorkerRecoveryClaimStatus
  exhausted_pool_json: string | null
  successor_json: string | null
  successor_dispatch_id: string | null
  pause_reason: string | null
  checkpoint_revision: number | null
  created_at: string
  updated_at: string
}

function parseOptionalJson<T>(raw: string | null): T | undefined {
  if (!raw) {
    return undefined
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only finalizeRecovery writes these columns.
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

function rowToRecord(row: RecoveryRow): WorkerRecoveryRecord {
  const exhaustedPool = parseOptionalJson<WorkerExhaustedPoolSummary>(row.exhausted_pool_json)
  const successor = parseOptionalJson<WorkerSuccessorSummary>(row.successor_json)
  return {
    eventKey: row.event_key,
    taskId: row.task_id,
    dispatchId: row.dispatch_id,
    scopeId: row.scope_id,
    runtimeEpoch: row.runtime_epoch,
    status: row.status,
    ...(exhaustedPool ? { exhaustedPool } : {}),
    ...(successor ? { successor } : {}),
    ...(row.successor_dispatch_id ? { successorDispatchId: row.successor_dispatch_id } : {}),
    ...(row.pause_reason ? { pauseReason: row.pause_reason } : {}),
    ...(row.checkpoint_revision !== null
      ? { checkpointRevision: Number(row.checkpoint_revision) }
      : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export type ClaimRecoveryResult =
  | {
      kind: 'claimed'
      record: WorkerRecoveryRecord
      supersededStaleEventKey?: string
      reclaimedFromPriorEpoch?: boolean
      alreadyRetiredBeforeRestart?: boolean
    }
  | { kind: 'duplicate'; record: WorkerRecoveryRecord }
  | { kind: 'already_claiming'; record: WorkerRecoveryRecord }
  | { kind: 'already_active'; existingDispatchId: string }

export class WorkerRecoveryClaimsStore {
  constructor(private readonly db: Database.Database) {}

  tryClaimRecovery(input: {
    eventKey: string
    taskId: string
    dispatchId: string
    scopeId: string
    runtimeEpoch: string
    now?: number
  }): ClaimRecoveryResult {
    const timestamp = new Date(input.now ?? Date.now()).toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.readByEventKey(input.eventKey)
      if (existing) {
        if (existing.status === 'claiming' && existing.runtimeEpoch !== input.runtimeEpoch) {
          const reconciled = this.resolvePriorEpochClaim(existing, input, timestamp)
          this.db.exec('COMMIT')
          return reconciled
        }
        this.db.exec('COMMIT')
        return { kind: 'duplicate', record: existing }
      }

      // Check for another active recovery claim on this task.
      const activeClaim = this.readActiveClaim(input.taskId)
      let supersededStaleEventKey: string | undefined
      if (activeClaim) {
        if (activeClaim.runtimeEpoch === input.runtimeEpoch) {
          this.db.exec('COMMIT')
          return { kind: 'already_claiming', record: activeClaim }
        }
        const successor = this.findLaterDispatchForTask(activeClaim.taskId, activeClaim.dispatchId)
        if (successor) {
          this.markClaimResolvedToSuccessor(activeClaim.eventKey, successor.id, timestamp)
          this.db.exec('COMMIT')
          return { kind: 'already_active', existingDispatchId: successor.id }
        }
        // Claim belonged to a crashed/prior runtime epoch with no successor: supersede it.
        this.db
          .prepare(
            `UPDATE worker_quota_recoveries
                SET status = 'superseded',
                    pause_reason = 'Superseded after runtime restart',
                    updated_at = ?
              WHERE event_key = ?`
          )
          .run(timestamp, activeClaim.eventKey)
        supersededStaleEventKey = activeClaim.eventKey
      }

      // Single active worker invariant: refuse if another open dispatch owns this task.
      const otherOpen = this.findOpenOtherDispatch(input.taskId, input.dispatchId)
      if (otherOpen) {
        this.db.exec('COMMIT')
        return { kind: 'already_active', existingDispatchId: otherOpen }
      }

      this.db
        .prepare(
          `INSERT INTO worker_quota_recoveries (
             event_key, task_id, dispatch_id, scope_id, runtime_epoch, status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'claiming', ?, ?)`
        )
        .run(
          input.eventKey,
          input.taskId,
          input.dispatchId,
          input.scopeId,
          input.runtimeEpoch,
          timestamp,
          timestamp
        )
      const record = this.readByEventKey(input.eventKey)!
      this.db.exec('COMMIT')
      return {
        kind: 'claimed',
        record,
        ...(supersededStaleEventKey ? { supersededStaleEventKey } : {})
      }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** On startup, finalize crashed `claiming` rows that already persisted a successor dispatch. */
  reconcileStaleClaimsWithExistingSuccessor(now = Date.now()): number {
    const timestamp = new Date(now).toISOString()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches RecoveryRow.
    const rows = this.db
      .prepare(
        `SELECT event_key, task_id, dispatch_id, scope_id, runtime_epoch, status,
                exhausted_pool_json, successor_json, successor_dispatch_id, pause_reason,
                checkpoint_revision, created_at, updated_at
           FROM worker_quota_recoveries
          WHERE status = 'claiming'`
      )
      .all() as RecoveryRow[]
    let resolved = 0
    for (const row of rows) {
      const successor = this.findLaterDispatchForTask(row.task_id, row.dispatch_id)
      if (successor) {
        this.markClaimResolvedToSuccessor(row.event_key, successor.id, timestamp)
        resolved += 1
      }
    }
    return resolved
  }

  /** True when quota recovery already claimed, paused, or resumed past this dispatch. */
  hasBlockingRecoveryForDispatch(dispatchId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS hit FROM worker_quota_recoveries
          WHERE dispatch_id = ?
            AND status IN ('claiming', 'resumed', 'paused_uncertain', 'paused_no_candidate')
          LIMIT 1`
      )
      .get(dispatchId)
    return Boolean(row)
  }

  private resolvePriorEpochClaim(
    existing: WorkerRecoveryRecord,
    input: { taskId: string; dispatchId: string; runtimeEpoch: string },
    timestamp: string
  ): ClaimRecoveryResult {
    const successor = this.findLaterDispatchForTask(existing.taskId, existing.dispatchId)
    if (successor) {
      this.markClaimResolvedToSuccessor(existing.eventKey, successor.id, timestamp)
      return { kind: 'already_active', existingDispatchId: successor.id }
    }
    const otherOpen = this.findOpenOtherDispatch(input.taskId, input.dispatchId)
    if (otherOpen) {
      this.markClaimResolvedToSuccessor(existing.eventKey, otherOpen, timestamp)
      return { kind: 'already_active', existingDispatchId: otherOpen }
    }
    const dispatchRow = this.db
      .prepare('SELECT capability_revoked_at FROM dispatch_contexts WHERE id = ?')
      .get(input.dispatchId)
    const alreadyRetired =
      typeof dispatchRow?.capability_revoked_at === 'string' &&
      dispatchRow.capability_revoked_at.length > 0
    this.db
      .prepare(
        `UPDATE worker_quota_recoveries
            SET runtime_epoch = ?,
                pause_reason = 'Reclaimed after runtime restart',
                updated_at = ?
          WHERE event_key = ?`
      )
      .run(input.runtimeEpoch, timestamp, existing.eventKey)
    const record = this.readByEventKey(existing.eventKey)!
    return {
      kind: 'claimed',
      record,
      reclaimedFromPriorEpoch: true,
      ...(alreadyRetired ? { alreadyRetiredBeforeRestart: true } : {})
    }
  }

  private findOpenOtherDispatch(taskId: string, dispatchId: string): string | null {
    const otherOpen = this.db
      .prepare(
        `SELECT id FROM dispatch_contexts
          WHERE task_id = ?
            AND id <> ?
            AND status IN ('pending', 'dispatched')
          ORDER BY rowid DESC
          LIMIT 1`
      )
      .get(taskId, dispatchId)
    return otherOpen && typeof otherOpen.id === 'string' ? otherOpen.id : null
  }

  private findLaterDispatchForTask(
    taskId: string,
    originalDispatchId: string
  ): { id: string; status: string } | null {
    const origRow = this.db
      .prepare('SELECT rowid AS rid FROM dispatch_contexts WHERE id = ?')
      .get(originalDispatchId)
    const origRid = typeof origRow?.rid === 'number' ? origRow.rid : 0
    const row = this.db
      .prepare(
        `SELECT id, status FROM dispatch_contexts
          WHERE task_id = ?
            AND id <> ?
            AND rowid > ?
          ORDER BY rowid DESC
          LIMIT 1`
      )
      .get(taskId, originalDispatchId, origRid)
    if (row && typeof row.id === 'string' && typeof row.status === 'string') {
      return { id: row.id, status: row.status }
    }
    return null
  }

  private markClaimResolvedToSuccessor(
    eventKey: string,
    successorDispatchId: string,
    timestamp: string
  ): void {
    this.db
      .prepare(
        `UPDATE worker_quota_recoveries
            SET status = 'resumed',
                successor_dispatch_id = COALESCE(successor_dispatch_id, ?),
                pause_reason = 'Reconciled existing successor dispatch after runtime restart',
                updated_at = ?
          WHERE event_key = ?`
      )
      .run(successorDispatchId, timestamp, eventKey)
  }

  finalizeRecovery(
    eventKey: string,
    update: {
      status: Exclude<WorkerRecoveryClaimStatus, 'claiming'>
      exhaustedPool?: WorkerExhaustedPoolSummary
      successor?: WorkerSuccessorSummary
      successorDispatchId?: string
      pauseReason?: string
      checkpointRevision?: number
      now?: number
    }
  ): WorkerRecoveryRecord | null {
    const timestamp = new Date(update.now ?? Date.now()).toISOString()
    this.db
      .prepare(
        `UPDATE worker_quota_recoveries
            SET status = ?,
                exhausted_pool_json = COALESCE(?, exhausted_pool_json),
                successor_json = COALESCE(?, successor_json),
                successor_dispatch_id = COALESCE(?, successor_dispatch_id),
                pause_reason = ?,
                checkpoint_revision = COALESCE(?, checkpoint_revision),
                updated_at = ?
          WHERE event_key = ?`
      )
      .run(
        update.status,
        update.exhaustedPool ? JSON.stringify(update.exhaustedPool) : null,
        update.successor ? JSON.stringify(update.successor) : null,
        update.successorDispatchId ?? null,
        update.pauseReason ?? null,
        update.checkpointRevision ?? null,
        timestamp,
        eventKey
      )
    return this.readByEventKey(eventKey)
  }

  getByEventKey(eventKey: string): WorkerRecoveryRecord | null {
    return this.readByEventKey(eventKey)
  }

  getLatestForTask(taskId: string): WorkerRecoveryRecord | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches RecoveryRow.
    const row = this.db
      .prepare(
        `SELECT event_key, task_id, dispatch_id, scope_id, runtime_epoch, status,
                exhausted_pool_json, successor_json, successor_dispatch_id, pause_reason,
                checkpoint_revision, created_at, updated_at
           FROM worker_quota_recoveries
          WHERE task_id = ?
          ORDER BY updated_at DESC, rowid DESC
          LIMIT 1`
      )
      .get(taskId) as RecoveryRow | undefined
    return row ? rowToRecord(row) : null
  }

  listForTask(taskId: string, limit = 20): WorkerRecoveryRecord[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches RecoveryRow.
    const rows = this.db
      .prepare(
        `SELECT event_key, task_id, dispatch_id, scope_id, runtime_epoch, status,
                exhausted_pool_json, successor_json, successor_dispatch_id, pause_reason,
                checkpoint_revision, created_at, updated_at
           FROM worker_quota_recoveries
          WHERE task_id = ?
          ORDER BY updated_at DESC, rowid DESC
          LIMIT ?`
      )
      .all(taskId, Math.max(1, Math.floor(limit))) as RecoveryRow[]
    return rows.map(rowToRecord)
  }

  private readByEventKey(eventKey: string): WorkerRecoveryRecord | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches RecoveryRow.
    const row = this.db
      .prepare(
        `SELECT event_key, task_id, dispatch_id, scope_id, runtime_epoch, status,
                exhausted_pool_json, successor_json, successor_dispatch_id, pause_reason,
                checkpoint_revision, created_at, updated_at
           FROM worker_quota_recoveries
          WHERE event_key = ?`
      )
      .get(eventKey) as RecoveryRow | undefined
    return row ? rowToRecord(row) : null
  }

  private readActiveClaim(taskId: string): WorkerRecoveryRecord | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches RecoveryRow.
    const row = this.db
      .prepare(
        `SELECT event_key, task_id, dispatch_id, scope_id, runtime_epoch, status,
                exhausted_pool_json, successor_json, successor_dispatch_id, pause_reason,
                checkpoint_revision, created_at, updated_at
           FROM worker_quota_recoveries
          WHERE task_id = ? AND status = 'claiming'
          LIMIT 1`
      )
      .get(taskId) as RecoveryRow | undefined
    return row ? rowToRecord(row) : null
  }
}
