import {
  workerKeepOpenReason,
  type WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../orchestration-db'
import { runInImmediateTransaction } from '../worker-terminal/worker-terminal-still-owned-listing'

// What a transfer overwrites, except the auto-close: it would close the terminal under the person's draft.
const RETURNED_COLUMNS = [
  'owner_dispatch_id',
  'prior_owner_dispatch_ids',
  'terminal_handle',
  'pane_key',
  'process_incarnation',
  'endpoint_id',
  'endpoint_incarnation',
  'host_scope',
  'release_state',
  'retained_reason',
  'release_requested_at',
  'release_completed_at',
  'release_error'
] as const satisfies readonly (keyof WorkerTerminalResourceRow)[]

/** Undoes `prepareStartingWorkerAuthority` on a reused terminal that refused the brief: `takenOver` goes
 *  back to its earlier owner, which no longer closes it on its own. */
export function returnStartingWorkerAuthority(
  this: OrchestrationDb,
  dispatchId: string,
  takenOver: WorkerTerminalResourceRow | undefined
): void {
  runInImmediateTransaction(this, () => {
    const held = this.getWorkerTerminalResourceByOwner(dispatchId)
    if (!held || this.getWorkerDispatch(dispatchId)?.state !== 'starting') {
      return
    }
    this.db
      .prepare(
        `UPDATE dispatch_contexts
            SET assignee_handle = NULL, assignee_pane_key = NULL, assignee_orca_session_id = NULL,
                process_incarnation = NULL, host_scope = NULL, launch_token_hash = NULL
          WHERE id = ?`
      )
      .run(dispatchId)
    if (!takenOver) {
      this.db
        .prepare(
          "DELETE FROM worker_terminal_resources WHERE id = ? AND ownership_state = 'external'"
        )
        .run(held.id)
      return
    }
    // A Keep open chosen since the transfer stays.
    const { release_state, retained_reason } = workerKeepOpenReason(held) ? held : takenOver
    const returned = { ...takenOver, release_state, retained_reason }
    this.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET ${RETURNED_COLUMNS.map((column) => `${column} = ?`).join(', ')},
                updated_at = datetime('now')
          WHERE id = ?`
      )
      .run(...RETURNED_COLUMNS.map((column) => returned[column]), held.id)
  })
}
