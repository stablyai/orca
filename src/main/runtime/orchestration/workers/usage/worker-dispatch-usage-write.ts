import type { OrchestrationDbConnection } from '../../db/orchestration-db'
import type { WorkerDispatchUsage } from './worker-dispatch-usage-summary'
import { reopenedSessionSql } from './reopened-worker-session'

/** A later Dispatch to the same chat or kept terminal, or one that reopened this conversation, so
 *  the same provider session, created before
 *  a whole-session meter's tail ends (5 minutes after this one completed). */
const SHARED_SOON_SQL = `EXISTS (
  SELECT 1 FROM dispatch_contexts next
   WHERE next.id <> dispatch_contexts.id
     AND ((dispatch_contexts.assignee_orca_session_id IS NOT NULL
         AND next.assignee_orca_session_id = dispatch_contexts.assignee_orca_session_id)
       OR (dispatch_contexts.assignee_orca_session_id IS NULL
         AND dispatch_contexts.assignee_handle IS NOT NULL
         AND next.assignee_handle = dispatch_contexts.assignee_handle)
       OR (next.follow_up_of_dispatch_id = dispatch_contexts.id
         AND ${reopenedSessionSql('dispatch_contexts.id', 'next.id')}))
     AND (julianday(next.created_at) > julianday(dispatch_contexts.created_at)
       OR (julianday(next.created_at) = julianday(dispatch_contexts.created_at)
         AND next.rowid > dispatch_contexts.rowid))
     AND julianday(next.created_at) <= julianday(dispatch_contexts.completed_at, '+5 minutes')
)`

/** One statement per settled Dispatch, once: a recorded row is never rewritten. `ifShared`, when
 *  given, is stored instead should a Dispatch sharing the session have started since it was read. */
export function writeWorkerDispatchUsage(
  { db }: OrchestrationDbConnection,
  dispatchId: string,
  usage: WorkerDispatchUsage,
  ifShared: WorkerDispatchUsage | null = null
): void {
  db.prepare(
    `UPDATE dispatch_contexts
        SET usage = CASE WHEN ? IS NOT NULL AND ${SHARED_SOON_SQL} THEN ? ELSE ? END
      WHERE id = ? AND usage IS NULL`
  ).run(
    ifShared ? 1 : null,
    ifShared ? JSON.stringify(ifShared) : null,
    JSON.stringify(usage),
    dispatchId
  )
}
