import { OrchestrationStore } from '../orchestration-store'
import { OrchestrationError } from '../../orchestration-error'
import type { DispatchContextRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'

type DispatchProgressUpdate = {
  dispatchId: string
  /** Null clears the note. */
  note: string | null
  at?: string
  /** Writes only while this recorded note is still the current one. */
  replaces?: Pick<DispatchContextRow, 'progress_note' | 'progress_updated_at'>
}

/** Update progress_note/progress_updated_at on an active dispatch inside an existing transaction. */
export function updateDispatchProgressNoteInTransaction(
  db: OrchestrationDb,
  params: DispatchProgressUpdate
): boolean {
  const at = params.note === null ? null : (params.at ?? new Date().toISOString())
  const { replaces } = params
  const updated = db.withProgressOnlyWorkerStatusNotice(() =>
    db.db
      .prepare(
        `UPDATE dispatch_contexts
            SET progress_note = ?, progress_updated_at = ?
          WHERE id = ? AND status = 'dispatched'
            AND (? OR (progress_note = ? AND progress_updated_at = ?))`
      )
      .run(
        params.note,
        at,
        params.dispatchId,
        replaces ? 0 : 1,
        replaces?.progress_note ?? null,
        replaces?.progress_updated_at ?? null
      )
  )
  return updated.changes === 1
}

export class WorkerProgressStore extends OrchestrationStore {
  recordWorkerProgress(params: DispatchProgressUpdate): DispatchContextRow {
    return this.notifyCrewAfter('recordWorkerProgress', params, () => {
      if (
        !updateDispatchProgressNoteInTransaction(this.orchestration, params) &&
        !params.replaces
      ) {
        throw new OrchestrationError(
          'dispatch_inactive',
          `Dispatch ${params.dispatchId} is not active.`
        )
      }
      this.orchestration.workerDockSources?.changedDispatchProgress(params.dispatchId)
      const reloaded = this.orchestration.dispatches.getDispatchContextById(params.dispatchId)
      if (!reloaded) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Dispatch ${params.dispatchId} was not found.`
        )
      }
      return reloaded
    })
  }
}
