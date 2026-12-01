import { OrchestrationError } from '../../orchestration-error'
import type { DispatchContextRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'

/** Update progress_note/progress_updated_at on an active dispatch inside an existing transaction. */
export function updateDispatchProgressNoteInTransaction(
  db: OrchestrationDb,
  params: { dispatchId: string; note: string; at?: string; starting?: true }
): boolean {
  const at = params.at ?? new Date().toISOString()
  const updated = db.withProgressOnlyWorkerStatusNotice(() =>
    db.db
      .prepare(
        `UPDATE dispatch_contexts
            SET progress_note = ?, progress_updated_at = ?
          WHERE id = ? AND (status = 'dispatched' OR (status = 'pending' AND ?))`
      )
      .run(params.note, at, params.dispatchId, params.starting ? 1 : 0)
  )
  return updated.changes === 1
}

export function recordWorkerProgress(
  this: OrchestrationDb,
  params: { dispatchId: string; note: string; at?: string }
): DispatchContextRow {
  if (!updateDispatchProgressNoteInTransaction(this, params)) {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Dispatch ${params.dispatchId} is not active.`
    )
  }
  this.workerDockSources?.changedDispatchProgress(params.dispatchId)
  const reloaded = this.getDispatchContextById(params.dispatchId)
  if (!reloaded) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Dispatch ${params.dispatchId} was not found.`
    )
  }
  return reloaded
}

export type DispatchProgressMethods = {
  recordWorkerProgress: typeof recordWorkerProgress
}

export function attachDispatchProgress(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, { recordWorkerProgress })
}
