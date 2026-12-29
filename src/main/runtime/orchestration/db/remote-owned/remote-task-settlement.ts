import type { OrchestrationDbConnection } from '../orchestration-db'
import { REMOTE_RUN_LINK_LINK_COLUMNS } from '../remote-row-column-lists'
import type { RemoteRunLinkRow } from './remote-run-links'
import { SETTLEMENT_ANSWERED } from './remote-settlement-state'

/** A Task settled here for the server to settle too, with the link it goes over. */
export type OwedRemoteTaskSettlement = RemoteRunLinkRow & {
  position: number
  dispatch_id: string
  task_id: string
  status: 'completed' | 'failed'
  result: string | null
}

/**
 * Tasks settled here with an attempt on that server that ended without success, so the server's own
 * copy may still be open. Whether it is, the server decides. A result from an attempt that ran
 * anywhere else stays here: that server gets only the status. Runs on the reader thread.
 */
export function readOwedRemoteTaskSettlements(
  connection: OrchestrationDbConnection,
  args: { environmentId: string; after: number; limit: number }
): OwedRemoteTaskSettlement[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column projection, with the Task statuses the join admits.
  return connection.db
    .prepare(
      `SELECT ${REMOTE_RUN_LINK_LINK_COLUMNS},
         record.rowid AS position, record.dispatch_id, record.task_id, task.status,
         CASE WHEN placement.task_id IS NOT NULL THEN task.result END AS result
       FROM remote_dispatches record
       JOIN remote_run_links link
         ON link.conversation_id = record.conversation_id AND link.state = 'open'
       JOIN tasks task ON task.id = record.task_id AND task.run_id = record.run_id
         AND task.status IN ('completed', 'failed')
       LEFT JOIN remote_placements placement ON placement.task_id = record.task_id
         AND placement.dispatch_id = record.dispatch_id AND placement.state = 'accepted'
       WHERE record.environment_id = ? AND record.rowid > ? AND record.settlement_state < ${SETTLEMENT_ANSWERED}
         AND record.status NOT IN ('pending', 'dispatched', 'completed')
         AND (record.worker_state IS NULL OR record.worker_state IN ('failed', 'stopped', 'abandoned'))
       ORDER BY record.rowid LIMIT ?`
    )
    .all(args.environmentId, args.after, args.limit) as OwedRemoteTaskSettlement[]
}
