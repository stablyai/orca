import {
  workerKeepOpenReason,
  type WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../orchestration-db'
import { runInImmediateTransaction } from '../worker-terminal/worker-terminal-still-owned-listing'

/** Undoes `prepareStartingWorkerAuthority` on a reused terminal that refused the brief: `takenOver` goes
 *  back to its earlier owner, without its auto-close, which would lose the person's draft. */
export function returnStartingWorkerAuthority(
  orchestration: OrchestrationDb,
  dispatchId: string,
  takenOver: WorkerTerminalResourceRow | undefined
): void {
  runInImmediateTransaction(orchestration, () => {
    const held = orchestration.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
    if (
      !held ||
      orchestration.workerDispatches.getWorkerDispatch(dispatchId)?.state !== 'starting'
    ) {
      return
    }
    orchestration.db
      .prepare(
        `UPDATE dispatch_contexts
            SET assignee_handle = NULL, assignee_pane_key = NULL, assignee_orca_session_id = NULL,
                process_incarnation = NULL, host_scope = NULL, launch_token_hash = NULL
          WHERE id = ?`
      )
      .run(dispatchId)
    if (!takenOver) {
      orchestration.db
        .prepare(
          "DELETE FROM worker_terminal_resources WHERE id = ? AND ownership_state = 'external'"
        )
        .run(held.id)
      return
    }
    // A Keep open chosen since the transfer stays.
    const release = workerKeepOpenReason(held) ? held : takenOver
    orchestration.db
      .prepare(
        `UPDATE worker_terminal_resources
            SET owner_dispatch_id = ?, prior_owner_dispatch_ids = ?, release_state = ?,
                retained_reason = ?, release_requested_at = ?, release_completed_at = ?,
                release_error = ?, updated_at = datetime('now')
          WHERE id = ?`
      )
      .run(
        takenOver.owner_dispatch_id,
        takenOver.prior_owner_dispatch_ids,
        release.release_state,
        release.retained_reason,
        takenOver.release_requested_at,
        takenOver.release_completed_at,
        takenOver.release_error,
        held.id
      )
  })
}
