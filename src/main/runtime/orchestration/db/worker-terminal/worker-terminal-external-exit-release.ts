import type { OrchestrationDb } from '../orchestration-db'

/** An ended external terminal of a verdict-settled worker stops holding a retained row. */
export function settleExternallyEndedWorkerTerminals(
  this: OrchestrationDb,
  processIncarnation: string
): number {
  if (!processIncarnation) {
    return 0
  }
  return Number(
    this.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET release_state = 'released', ownership_state = 'released', retained_reason = NULL,
                auto_release_at = NULL, release_completed_at = COALESCE(release_completed_at, datetime('now')),
                release_error = NULL, updated_at = datetime('now')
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
      .run(processIncarnation).changes
  )
}

export type WorkerTerminalExternalExitReleaseMethods = {
  settleExternallyEndedWorkerTerminals: typeof settleExternallyEndedWorkerTerminals
}

export function attachWorkerTerminalExternalExitRelease(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    settleExternallyEndedWorkerTerminals
  })
}
