// Read on the orchestration reader thread only.
import type { OrchestrationDbConnection } from '../orchestration-db'

/** Dispatches not settled yet, then the ones they follow up: an item may link any step of a worker. */
export function readUnsettledDispatchChains(
  { db }: OrchestrationDbConnection,
  limit: number
): string[] {
  return db
    .prepare(
      `WITH RECURSIVE chain(id, earlier) AS (
         SELECT id, follow_up_of_dispatch_id FROM dispatch_contexts
           WHERE status IN ('pending', 'dispatched')
         UNION SELECT d.id, d.follow_up_of_dispatch_id
           FROM chain JOIN dispatch_contexts d ON d.id = chain.earlier)
       SELECT id FROM chain LIMIT ?`
    )
    .all(limit)
    .map((row) => String(row.id))
}
