import type { OrchestrationDb } from '../orchestration-db'
import { WORKER_TERMINAL_RESOURCE_COLUMN_LIST } from '../row-column-lists'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'
import {
  deriveWorkerOutputReferenceFromSavedState,
  releaseCommitFieldsForCapturedArchive
} from '../../workers/archives/worker-output-archive'

/** An ended external terminal of a verdict-settled worker stops holding a retained row. */
export function settleExternallyEndedWorkerTerminals(
  this: OrchestrationDb,
  processIncarnation: string
): number {
  if (!processIncarnation) {
    return 0
  }
  const ownsTransaction = !this.db.isTransaction
  if (ownsTransaction) {
    this.db.exec('BEGIN IMMEDIATE')
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column projection matches WorkerTerminalResourceRow.
    const rows = this.db
      .prepare(
        `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources
          WHERE process_incarnation = ?
            AND ownership_state = 'external'
            AND (release_state = 'not_requested'
              OR (release_state = 'retained' AND retained_reason = 'external_terminal'))
            AND terminal_handle NOT LIKE 'structworker\\_%' ESCAPE '\\'
            AND EXISTS (
              SELECT 1 FROM worker_dispatches w
               WHERE w.dispatch_id = worker_terminal_resources.owner_dispatch_id
                 AND w.state IN ('succeeded', 'failed')
                 AND w.stage = 'settled'
            )`
      )
      .all(processIncarnation) as WorkerTerminalResourceRow[]
    let released = 0
    for (const resource of rows) {
      const captured = this.hasWorkerTerminalArchive(resource.owner_dispatch_id)
        ? null
        : releaseCommitFieldsForCapturedArchive(
            deriveWorkerOutputReferenceFromSavedState({ resource })
          )
      if (captured) {
        this.storeWorkerTerminalArchive({
          dispatchId: resource.owner_dispatch_id,
          resourceId: resource.id,
          kind: captured.kind,
          content: captured.content
        })
      }
      released += Number(
        this.db
          .prepare(
            `UPDATE worker_terminal_resources
                SET release_state = 'released', ownership_state = 'released', retained_reason = NULL,
                    auto_release_at = NULL, archive_source = COALESCE(?, archive_source),
                    archive_status = COALESCE(?, archive_status),
                    release_completed_at = COALESCE(release_completed_at, datetime('now')),
                    release_error = NULL, updated_at = datetime('now')
              WHERE id = ? AND process_incarnation = ?
                AND ownership_state = 'external'
                AND (release_state = 'not_requested'
                  OR (release_state = 'retained' AND retained_reason = 'external_terminal'))`
          )
          .run(
            captured?.archiveSource ?? null,
            captured?.archiveStatus ?? null,
            resource.id,
            processIncarnation
          ).changes
      )
    }
    if (ownsTransaction) {
      this.db.exec('COMMIT')
    }
    return released
  } catch (error) {
    if (ownsTransaction) {
      this.db.exec('ROLLBACK')
    }
    throw error
  }
}

export type WorkerTerminalExternalExitReleaseMethods = {
  settleExternallyEndedWorkerTerminals: typeof settleExternallyEndedWorkerTerminals
}

export function attachWorkerTerminalExternalExitRelease(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    settleExternallyEndedWorkerTerminals
  })
}
