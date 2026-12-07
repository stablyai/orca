import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlySessionPolicyStatus
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'
import type { OrchestrationDb } from '../orchestration-db'

const StartOptionsObjectSchema = lazyZodSchema(() => z.record(z.string(), z.unknown()))
const StartOptionsRowSchema = lazyZodSchema(() => z.object({ start_options: z.string() }))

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

export function isReadOnlyWorkerSession(this: OrchestrationDb, sessionId: string): boolean {
  const row = StartOptionsRowSchema.safeParse(
    this.db
      .prepare(
        `SELECT w.start_options FROM dispatch_contexts d
         JOIN worker_dispatches w ON w.dispatch_id = d.id
         WHERE d.assignee_orca_session_id = ?
         ORDER BY d.rowid DESC
         LIMIT 1`
      )
      .get(sessionId)
  )
  if (!row.success) {
    return false
  }
  try {
    const parsed = StartOptionsObjectSchema.safeParse(JSON.parse(row.data.start_options))
    return parsed.success && parsed.data.readonly === true
  } catch {
    return false
  }
}

export type WorkerDispatchReadOnlyMethods = {
  recordWorkerReadOnlyState: typeof recordWorkerReadOnlyState
  hasOtherActiveWorkerInWorktree: typeof hasOtherActiveWorkerInWorktree
  isReadOnlyWorkerSession: typeof isReadOnlyWorkerSession
}

export function attachWorkerDispatchReadOnly(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    recordWorkerReadOnlyState,
    hasOtherActiveWorkerInWorktree,
    isReadOnlyWorkerSession
  })
}
