import type { OrchestrationDb } from '../orchestration-db'

const ADOPT_LOCAL_WORKERS_SQL = `
  UPDATE dispatch_contexts
     SET creator_turn_source = 'connector'
   WHERE creator_orca_session_id IN (SELECT value FROM json_each(?1))
     AND creator_turn_source IS NULL
     AND status IN ('pending', 'dispatched')`

const ADOPT_REMOTE_WORKERS_SQL = `
  UPDATE remote_dispatches
     SET creator_turn_source = 'connector'
   WHERE creator_orca_session_id IN (SELECT value FROM json_each(?1))
     AND creator_turn_source IS NULL
     AND asker_proven = 1
     AND task_settled_here = 0`

/**
 * Promotes active pre-binding workers created by a native chat into connector-reporting workers
 * so their async `worker_done` / `escalation` reports route into the newly bound IM topic.
 */
export function adoptSessionWorkersForConnector(
  orchestrationDb: Pick<OrchestrationDb, 'db'> | null | undefined,
  creatorSessionIds: readonly string[]
): number {
  const uniqueIds = [...new Set(creatorSessionIds.filter((id) => id.trim().length > 0))]
  if (!orchestrationDb || uniqueIds.length === 0) {
    return 0
  }
  const encoded = JSON.stringify(uniqueIds)
  let updated = Number(orchestrationDb.db.prepare(ADOPT_LOCAL_WORKERS_SQL).run(encoded).changes)
  try {
    updated += Number(orchestrationDb.db.prepare(ADOPT_REMOTE_WORKERS_SQL).run(encoded).changes)
  } catch {
    // Older or minimal test databases without remote_dispatches skip remote promotion.
  }
  return updated
}
