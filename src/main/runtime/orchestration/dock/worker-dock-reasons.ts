// Each finished worker's end reason, in one read; no Zod, so the orchestration reader thread can run it.
import type { OrchestrationDbConnection } from '../db/orchestration-db'

/** Each worker's end reason as the strip shows it, for readers outside the strip. */
export function readWorkerDockReasons(
  db: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): Map<string, string> {
  const rows = dispatchIds.length
    ? db.db
        .prepare(`SELECT f.dispatch_id, f.reason FROM json_each(?) selected
      CROSS JOIN worker_dock_facts f ON f.dispatch_id = selected.value WHERE f.reason IS NOT NULL`)
        .all(JSON.stringify(dispatchIds))
    : []
  return new Map(rows.map((row) => [String(row.dispatch_id), String(row.reason)]))
}
