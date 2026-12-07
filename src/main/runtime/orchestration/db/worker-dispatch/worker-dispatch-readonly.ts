import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlySessionPolicyStatus
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'
import type { OrchestrationDb } from '../orchestration-db'

const StartOptionsObjectSchema = lazyZodSchema(() => z.record(z.string(), z.unknown()))
const SessionDispatchReadOnlyRowSchema = lazyZodSchema(() =>
  z.object({ start_options: z.string(), status: z.string() })
)

export function recordWorkerReadOnlyState(
  this: OrchestrationDb,
  dispatchId: string,
  state: {
    baseline: WorkerReadOnlyBaseline
    sessionPolicy: WorkerReadOnlySessionPolicyStatus
  }
): void {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const worker = this.getWorkerDispatch(dispatchId)
    if (worker) {
      let existing: Record<string, unknown> = {}
      try {
        const parsed = StartOptionsObjectSchema.safeParse(JSON.parse(worker.start_options))
        if (parsed.success) {
          existing = parsed.data
        }
      } catch {
        existing = {}
      }
      const next = JSON.stringify({
        ...existing,
        readonly: true,
        readonlyBaseline: state.baseline,
        readonlySessionPolicy: state.sessionPolicy
      })
      this.db
        .prepare('UPDATE worker_dispatches SET start_options = ? WHERE dispatch_id = ?')
        .run(next, dispatchId)
    }
    this.db.exec('COMMIT')
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export function hasOtherActiveWorkerInWorktree(
  this: OrchestrationDb,
  worktreeId: string,
  excludeDispatchId: string
): boolean {
  const local = this.db
    .prepare(
      `SELECT 1 FROM worker_dispatches w
       JOIN dispatch_contexts d ON d.id = w.dispatch_id
       WHERE w.worktree_id = ?
         AND w.dispatch_id <> ?
         AND d.status IN ('pending', 'dispatched')
       LIMIT 1`
    )
    .get(worktreeId, excludeDispatchId)
  if (local) {
    return true
  }
  const remote = this.db
    .prepare(
      `SELECT 1 FROM remote_dispatch_attachments
       WHERE worktree_id = ?
         AND dispatch_id <> ?
         AND state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown')
       LIMIT 1`
    )
    .get(worktreeId, excludeDispatchId)
  return Boolean(remote)
}

/** True when another worker is currently active on `worktreeId` OR overlapped in time with `excludeDispatchId` across local and remote tables. */
export function hasConcurrentWorkerInWorktree(
  this: OrchestrationDb,
  worktreeId: string,
  excludeDispatchId: string
): boolean {
  if (this.hasOtherActiveWorkerInWorktree(worktreeId, excludeDispatchId)) {
    return true
  }
  const laterLocal = this.db
    .prepare(
      `SELECT 1 FROM worker_dispatches w
       JOIN dispatch_contexts d ON d.id = w.dispatch_id
       WHERE w.worktree_id = ?
         AND w.dispatch_id <> ?
         AND (
           d.rowid > (SELECT rowid FROM dispatch_contexts WHERE id = ?)
           OR julianday(datetime(COALESCE(d.completed_at, d.dispatched_at, d.created_at))) > (
             SELECT julianday(datetime(created_at)) FROM dispatch_contexts WHERE id = ?
           )
           OR julianday(datetime(COALESCE(d.completed_at, d.dispatched_at, d.created_at))) >= (
             SELECT julianday(datetime(created_at)) FROM remote_dispatch_attachments WHERE dispatch_id = ?
           )
         )
       LIMIT 1`
    )
    .get(worktreeId, excludeDispatchId, excludeDispatchId, excludeDispatchId, excludeDispatchId)
  if (laterLocal) {
    return true
  }
  const laterRemote = this.db
    .prepare(
      `SELECT 1 FROM remote_dispatch_attachments
       WHERE worktree_id = ?
         AND dispatch_id <> ?
         AND (
           rowid > (SELECT rowid FROM remote_dispatch_attachments WHERE dispatch_id = ?)
           OR julianday(datetime(COALESCE(settled_at, created_at))) > (
             SELECT julianday(datetime(created_at)) FROM remote_dispatch_attachments WHERE dispatch_id = ?
           )
           OR julianday(datetime(COALESCE(settled_at, created_at))) >= (
             SELECT julianday(datetime(created_at)) FROM dispatch_contexts WHERE id = ?
           )
         )
       LIMIT 1`
    )
    .get(worktreeId, excludeDispatchId, excludeDispatchId, excludeDispatchId, excludeDispatchId)
  return Boolean(laterRemote)
}

export function getWorkerSessionReadOnlyDbState(
  this: OrchestrationDb,
  sessionId: string
): 'active-enforced' | 'none' | 'unknown' {
  const row = SessionDispatchReadOnlyRowSchema.safeParse(
    this.db
      .prepare(
        `SELECT w.start_options, d.status FROM dispatch_contexts d
         JOIN worker_dispatches w ON w.dispatch_id = d.id
         WHERE d.assignee_orca_session_id = ?
         ORDER BY d.rowid DESC
         LIMIT 1`
      )
      .get(sessionId)
  )
  if (!row.success) {
    return 'unknown'
  }
  if (row.data.status !== 'pending' && row.data.status !== 'dispatched') {
    return 'none'
  }
  try {
    const parsed = StartOptionsObjectSchema.safeParse(JSON.parse(row.data.start_options))
    return parsed.success &&
      parsed.data.readonly === true &&
      parsed.data.readonlySessionPolicy !== 'unavailable'
      ? 'active-enforced'
      : 'none'
  } catch {
    return 'none'
  }
}

export function isReadOnlyWorkerSession(this: OrchestrationDb, sessionId: string): boolean {
  return this.getWorkerSessionReadOnlyDbState(sessionId) === 'active-enforced'
}

export type WorkerDispatchReadOnlyMethods = {
  recordWorkerReadOnlyState: typeof recordWorkerReadOnlyState
  hasOtherActiveWorkerInWorktree: typeof hasOtherActiveWorkerInWorktree
  hasConcurrentWorkerInWorktree: typeof hasConcurrentWorkerInWorktree
  getWorkerSessionReadOnlyDbState: typeof getWorkerSessionReadOnlyDbState
  isReadOnlyWorkerSession: typeof isReadOnlyWorkerSession
}

export function attachWorkerDispatchReadOnly(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    recordWorkerReadOnlyState,
    hasOtherActiveWorkerInWorktree,
    hasConcurrentWorkerInWorktree,
    getWorkerSessionReadOnlyDbState,
    isReadOnlyWorkerSession
  })
}
