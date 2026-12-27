import type Database from '../../../../sqlite/sync-database'
import {
  WorkerExhaustedPoolSummarySchema,
  WorkerExternalEffectSchema,
  WorkerSuccessorSummarySchema,
  WorkerVerificationCheckSchema,
  type WorkerExhaustedPoolSummary,
  type WorkerExternalEffect,
  type WorkerSuccessorSummary,
  type WorkerTaskCheckpoint,
  type WorkerTaskCheckpointInput,
  type WorkerVerificationCheck
} from '#shared/orchestration/workers/worker-quota-recovery'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

export const WORKER_TASK_CHECKPOINTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS worker_task_checkpoints (
  task_id          TEXT NOT NULL,
  revision         INTEGER NOT NULL,
  worktree_id      TEXT,
  dispatch_id      TEXT,
  branch           TEXT,
  head_sha         TEXT,
  dirty            INTEGER,
  completed_steps  TEXT NOT NULL DEFAULT '[]',
  pending_changes  TEXT NOT NULL DEFAULT '[]',
  verification     TEXT NOT NULL DEFAULT '[]',
  external_effects TEXT NOT NULL DEFAULT '[]',
  summary          TEXT,
  recorded_by      TEXT,
  exhausted_pool   TEXT,
  successor        TEXT,
  updated_at       TEXT NOT NULL,
  PRIMARY KEY (task_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_worker_task_checkpoints_worktree
  ON worker_task_checkpoints(worktree_id, updated_at DESC)
  WHERE worktree_id IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS trg_tasks_delete_worker_checkpoints
  AFTER DELETE ON tasks
BEGIN
  DELETE FROM worker_task_checkpoints WHERE task_id = OLD.id;
END;
`

type CheckpointRow = {
  task_id: string
  revision: number
  worktree_id: string | null
  dispatch_id: string | null
  branch: string | null
  head_sha: string | null
  dirty: number | null
  completed_steps: string
  pending_changes: string
  verification: string
  external_effects: string
  summary: string | null
  recorded_by: string | null
  exhausted_pool: string | null
  successor: string | null
  updated_at: string
}

const StringArraySchema = lazyZodSchema(() => z.array(z.string()))
const VerificationArraySchema = lazyZodSchema(() => z.array(WorkerVerificationCheckSchema))
const ExternalEffectArraySchema = lazyZodSchema(() => z.array(WorkerExternalEffectSchema))

function parseJson<T>(raw: string | null, schema: z.ZodType<T>, fallback: T): T {
  if (!raw) {
    return fallback
  }
  try {
    const parsed = schema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : fallback
  } catch {
    return fallback
  }
}

function rowToCheckpoint(row: CheckpointRow): WorkerTaskCheckpoint {
  const exhaustedPool = row.exhausted_pool
    ? parseJson<WorkerExhaustedPoolSummary | undefined>(
        row.exhausted_pool,
        WorkerExhaustedPoolSummarySchema,
        undefined
      )
    : undefined
  const successor = row.successor
    ? parseJson<WorkerSuccessorSummary | undefined>(
        row.successor,
        WorkerSuccessorSummarySchema,
        undefined
      )
    : undefined
  return {
    taskId: row.task_id,
    revision: Number(row.revision),
    worktreeId: row.worktree_id,
    dispatchId: row.dispatch_id,
    ...(row.branch !== null ? { branch: row.branch } : {}),
    ...(row.head_sha !== null ? { headSha: row.head_sha } : {}),
    ...(row.dirty !== null ? { dirty: row.dirty === 1 } : {}),
    completedSteps: parseJson<string[]>(row.completed_steps, StringArraySchema, []),
    pendingChanges: parseJson<string[]>(row.pending_changes, StringArraySchema, []),
    verification: parseJson<WorkerVerificationCheck[]>(
      row.verification,
      VerificationArraySchema,
      []
    ),
    externalEffects: parseJson<WorkerExternalEffect[]>(
      row.external_effects,
      ExternalEffectArraySchema,
      []
    ),
    ...(row.summary !== null ? { summary: row.summary } : {}),
    ...(row.recorded_by !== null ? { recordedBy: row.recorded_by } : {}),
    ...(exhaustedPool ? { exhaustedPool } : {}),
    ...(successor ? { successor } : {}),
    updatedAt: row.updated_at
  }
}

export function normalizeCheckpointWorktreeId(
  worktreeId: string | null | undefined
): string | null | undefined {
  if (worktreeId === undefined) {
    return undefined
  }
  if (worktreeId === null) {
    return null
  }
  const trimmed = worktreeId.trim()
  if (!trimmed) {
    return null
  }
  return trimmed.startsWith('id:') ? trimmed.slice(3) || null : trimmed
}

function externalEffectKey(effect: Pick<WorkerExternalEffect, 'kind' | 'target'>): string {
  return `${effect.kind}\0${(effect.target ?? '').trim()}`
}

function mergeExternalEffects(
  existing: readonly WorkerExternalEffect[],
  incoming: readonly WorkerExternalEffect[]
): WorkerExternalEffect[] {
  const byKey = new Map<string, WorkerExternalEffect>()
  for (const effect of existing) {
    byKey.set(externalEffectKey(effect), effect)
  }
  for (const effect of incoming) {
    const key = externalEffectKey(effect)
    const prev = byKey.get(key)
    // Never silently downgrade an existing uncertain effect to not_started via a manual partial update
    // unless the caller explicitly provides a newer observation with the same target.
    byKey.set(key, prev ? { ...prev, ...effect } : effect)
  }
  return [...byKey.values()].slice(0, 100)
}

function applyReconciledEffects(
  latest: readonly WorkerExternalEffect[],
  reconciled: readonly WorkerExternalEffect[]
): WorkerExternalEffect[] {
  const reconciledByKey = new Map<string, WorkerExternalEffect>()
  for (const effect of reconciled) {
    reconciledByKey.set(externalEffectKey(effect), effect)
  }
  const out: WorkerExternalEffect[] = []
  const seen = new Set<string>()
  for (const effect of latest) {
    const key = externalEffectKey(effect)
    seen.add(key)
    const updated = reconciledByKey.get(key)
    if (!updated || effect.status !== 'uncertain') {
      out.push(effect)
      continue
    }
    out.push(updated)
  }
  for (const [key, effect] of reconciledByKey.entries()) {
    if (!seen.has(key)) {
      out.push(effect)
    }
  }
  return out.slice(0, 100)
}

function mergeRecordedCheckpoint(
  latest: WorkerTaskCheckpoint | null,
  input: WorkerTaskCheckpointInput
): WorkerTaskCheckpointInput {
  const worktreeId = normalizeCheckpointWorktreeId(input.worktreeId) ?? latest?.worktreeId ?? null
  const dispatchId = input.dispatchId ?? latest?.dispatchId ?? null
  const branch = input.branch ?? latest?.branch
  const headSha = input.headSha ?? latest?.headSha
  const dirty = input.dirty ?? latest?.dirty
  const summary = input.summary ?? latest?.summary
  const recordedBy = input.recordedBy ?? latest?.recordedBy
  const exhaustedPool = input.exhaustedPool ?? latest?.exhaustedPool
  const successor = input.successor ?? latest?.successor
  const completedSteps = [
    ...new Set([...(latest?.completedSteps ?? []), ...input.completedSteps])
  ].slice(0, 200)
  const pendingChanges =
    input.dirty === false && input.pendingChanges.length === 0
      ? []
      : [...new Set([...(latest?.pendingChanges ?? []), ...input.pendingChanges])].slice(0, 200)
  const verification = [...(latest?.verification ?? []), ...input.verification].slice(-100)
  const externalEffects = mergeExternalEffects(latest?.externalEffects ?? [], input.externalEffects)
  return {
    taskId: input.taskId,
    worktreeId,
    dispatchId,
    ...(branch !== undefined ? { branch } : {}),
    ...(headSha !== undefined ? { headSha } : {}),
    ...(dirty !== undefined ? { dirty } : {}),
    completedSteps,
    pendingChanges,
    verification,
    externalEffects,
    ...(summary !== undefined ? { summary } : {}),
    ...(recordedBy !== undefined ? { recordedBy } : {}),
    ...(exhaustedPool !== undefined ? { exhaustedPool } : {}),
    ...(successor !== undefined ? { successor } : {})
  }
}

type CheckpointRecoveryPatch = {
  worktreeId?: string | null
  dispatchId?: string | null
  branch?: string
  headSha?: string
  dirty?: boolean
  pendingChanges?: string[]
  externalEffects?: WorkerExternalEffect[]
  reconciledEffects?: WorkerExternalEffect[]
  exhaustedPool?: WorkerExhaustedPoolSummary
  successor?: WorkerSuccessorSummary
  recordedBy?: string
}

function mergeCheckpointPatch(
  latest: WorkerTaskCheckpoint | null,
  taskId: string,
  patch: CheckpointRecoveryPatch
): WorkerTaskCheckpointInput {
  const pick = <T>(next: T | undefined, prev: T | undefined): T | undefined =>
    next !== undefined ? next : prev
  const normalizedWorktree = normalizeCheckpointWorktreeId(patch.worktreeId)
  const branch = pick(patch.branch, latest?.branch)
  const headSha = pick(patch.headSha, latest?.headSha)
  const dirty = pick(patch.dirty, latest?.dirty)
  const recordedBy = pick(patch.recordedBy, latest?.recordedBy)
  const exhaustedPool = pick(patch.exhaustedPool, latest?.exhaustedPool)
  const successor = pick(patch.successor, latest?.successor)
  const pendingChanges =
    patch.dirty === false && !patch.pendingChanges?.length
      ? []
      : patch.pendingChanges?.length
        ? [...new Set([...(latest?.pendingChanges ?? []), ...patch.pendingChanges])].slice(0, 200)
        : (latest?.pendingChanges ?? [])
  const externalEffects = patch.reconciledEffects
    ? applyReconciledEffects(latest?.externalEffects ?? [], patch.reconciledEffects)
    : patch.externalEffects
      ? mergeExternalEffects(latest?.externalEffects ?? [], patch.externalEffects)
      : (latest?.externalEffects ?? [])
  return {
    taskId,
    worktreeId: pick(normalizedWorktree, latest?.worktreeId) ?? null,
    dispatchId: pick(patch.dispatchId, latest?.dispatchId) ?? null,
    ...(branch !== undefined ? { branch } : {}),
    ...(headSha !== undefined ? { headSha } : {}),
    ...(dirty !== undefined ? { dirty } : {}),
    completedSteps: latest?.completedSteps ?? [],
    pendingChanges,
    verification: latest?.verification ?? [],
    externalEffects,
    ...(latest?.summary !== undefined ? { summary: latest.summary } : {}),
    ...(recordedBy !== undefined ? { recordedBy } : {}),
    ...(exhaustedPool !== undefined ? { exhaustedPool } : {}),
    ...(successor !== undefined ? { successor } : {})
  }
}

export class WorkerCheckpointStore {
  constructor(private readonly db: Database.Database) {}

  recordCheckpoint(input: WorkerTaskCheckpointInput, now = Date.now()): WorkerTaskCheckpoint {
    const updatedAt = new Date(now).toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const merged = mergeRecordedCheckpoint(this.readLatestByTask(input.taskId), input)
      const next = this.insertRevision(merged, updatedAt)
      this.db.exec('COMMIT')
      return next
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Appends a new checkpoint revision preserving prior steps/checks/effects unless explicitly replaced. */
  updateCheckpointForRecovery(
    taskId: string,
    patch: CheckpointRecoveryPatch,
    now = Date.now()
  ): WorkerTaskCheckpoint {
    const updatedAt = new Date(now).toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const next = this.insertRevision(
        mergeCheckpointPatch(this.readLatestByTask(taskId), taskId, patch),
        updatedAt
      )
      this.db.exec('COMMIT')
      return next
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getLatestCheckpoint(taskId: string): WorkerTaskCheckpoint | null {
    return this.readLatestByTask(taskId)
  }

  getLatestCheckpointForWorktree(worktreeId: string): WorkerTaskCheckpoint | null {
    const normalized = normalizeCheckpointWorktreeId(worktreeId)
    if (!normalized) {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches CheckpointRow.
    const row = this.db
      .prepare(
        `SELECT task_id, revision, worktree_id, dispatch_id, branch, head_sha, dirty,
                completed_steps, pending_changes, verification, external_effects,
                summary, recorded_by, exhausted_pool, successor, updated_at
           FROM worker_task_checkpoints
          WHERE worktree_id = ?
          ORDER BY updated_at DESC, revision DESC
          LIMIT 1`
      )
      .get(normalized) as CheckpointRow | undefined
    return row ? rowToCheckpoint(row) : null
  }

  listCheckpoints(taskId: string, limit = 20): WorkerTaskCheckpoint[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches CheckpointRow.
    const rows = this.db
      .prepare(
        `SELECT task_id, revision, worktree_id, dispatch_id, branch, head_sha, dirty,
                completed_steps, pending_changes, verification, external_effects,
                summary, recorded_by, exhausted_pool, successor, updated_at
           FROM worker_task_checkpoints
          WHERE task_id = ?
          ORDER BY revision DESC
          LIMIT ?`
      )
      .all(taskId, Math.max(1, Math.floor(limit))) as CheckpointRow[]
    return rows.map(rowToCheckpoint)
  }

  private readLatestByTask(taskId: string): WorkerTaskCheckpoint | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches CheckpointRow.
    const row = this.db
      .prepare(
        `SELECT task_id, revision, worktree_id, dispatch_id, branch, head_sha, dirty,
                completed_steps, pending_changes, verification, external_effects,
                summary, recorded_by, exhausted_pool, successor, updated_at
           FROM worker_task_checkpoints
          WHERE task_id = ?
          ORDER BY revision DESC
          LIMIT 1`
      )
      .get(taskId) as CheckpointRow | undefined
    return row ? rowToCheckpoint(row) : null
  }

  private insertRevision(
    input: WorkerTaskCheckpointInput,
    updatedAt: string
  ): WorkerTaskCheckpoint {
    const revRow = this.db
      .prepare(
        'SELECT COALESCE(MAX(revision), 0) AS max_rev FROM worker_task_checkpoints WHERE task_id = ?'
      )
      .get(input.taskId)
    const revision = Number(revRow?.max_rev ?? 0) + 1
    this.db
      .prepare(
        `INSERT INTO worker_task_checkpoints (
           task_id, revision, worktree_id, dispatch_id, branch, head_sha, dirty,
           completed_steps, pending_changes, verification, external_effects,
           summary, recorded_by, exhausted_pool, successor, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.taskId,
        revision,
        input.worktreeId ?? null,
        input.dispatchId ?? null,
        input.branch ?? null,
        input.headSha ?? null,
        input.dirty === undefined ? null : input.dirty ? 1 : 0,
        JSON.stringify(input.completedSteps),
        JSON.stringify(input.pendingChanges),
        JSON.stringify(input.verification),
        JSON.stringify(input.externalEffects),
        input.summary ?? null,
        input.recordedBy ?? null,
        input.exhaustedPool ? JSON.stringify(input.exhaustedPool) : null,
        input.successor ? JSON.stringify(input.successor) : null,
        updatedAt
      )
    return {
      ...input,
      worktreeId: input.worktreeId ?? null,
      dispatchId: input.dispatchId ?? null,
      revision,
      updatedAt
    }
  }
}
