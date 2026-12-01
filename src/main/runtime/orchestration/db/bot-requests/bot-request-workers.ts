import type { OrchestrationDb } from '../orchestration-db'

/** The workers whose reports wake a bot's handoff again when their work ends. */
export function botRequestHasActiveWorkers(db: OrchestrationDb, sessionId: string): boolean {
  return Boolean(
    db.db
      .prepare(
        `SELECT 1 FROM (
       SELECT status FROM dispatch_contexts WHERE creator_orca_session_id = ? ORDER BY rowid DESC LIMIT 50
     ) WHERE status IN ('pending', 'dispatched') LIMIT 1`
      )
      .get(sessionId)
  )
}
