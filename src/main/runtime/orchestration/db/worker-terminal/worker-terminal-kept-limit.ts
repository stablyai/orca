import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../orchestration-db'
import { COORDINATOR_KEPT_SQL, OWNER_RELEASABLE_SQL } from './worker-terminal-close-eligibility'

/** How many finished workers a coordinator's keep-open (`--keep-open`, or a new workspace's default)
 *  holds open per host; older ones close. Keep open on the tab (`user_kept`) is never counted or closed. */
export const KEPT_OPEN_FINISHED_WORKER_LIMIT = 10

/** Requests release of each host's kept-open finished workers past its most recent `limit`, by when each
 *  finished or was last kept; an agent in a turn counts but stays open. */
export function claimWorkerTerminalsOverKeptLimit(
  this: OrchestrationDb,
  inTurn: (resource: WorkerTerminalResourceRow) => boolean = () => false,
  limit = KEPT_OPEN_FINISHED_WORKER_LIMIT
): number {
  if (this.workerAutoReleaseEnabled?.() === false) {
    return 0
  }
  // julianday: updated_at mixes ISO and SQLite spellings, which sort wrong as text.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table yields its row type.
  const kept = this.db
    .prepare(
      `SELECT * FROM worker_terminal_resources
        WHERE ${COORDINATOR_KEPT_SQL} AND ${OWNER_RELEASABLE_SQL}
        ORDER BY MAX(julianday(updated_at), COALESCE(
          (SELECT julianday(w.updated_at) FROM worker_dispatches w
            WHERE w.dispatch_id = worker_terminal_resources.owner_dispatch_id),
          (SELECT julianday(a.updated_at) FROM remote_dispatch_attachments a
            WHERE a.dispatch_id = worker_terminal_resources.owner_dispatch_id), 0)) DESC, id`
    )
    .all() as WorkerTerminalResourceRow[]
  const claim = this.db.prepare(
    `UPDATE worker_terminal_resources
        SET release_state = 'requested', retained_reason = NULL, auto_release_at = NULL,
            release_requested_at = datetime('now'), release_error = NULL, updated_at = datetime('now')
      WHERE id = ? AND ${COORDINATOR_KEPT_SQL}`
  )
  const keptPerHost = new Map<string | null, number>()
  let claimed = 0
  for (const resource of kept) {
    const count = (keptPerHost.get(resource.host_scope) ?? 0) + 1
    keptPerHost.set(resource.host_scope, count)
    if (count > limit && !inTurn(resource)) {
      claimed += Number(claim.run(resource.id).changes)
    }
  }
  return claimed
}
