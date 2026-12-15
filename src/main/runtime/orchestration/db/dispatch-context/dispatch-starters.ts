// Whose work Dispatches are (`starter_person`), many at once: one indexed read for any number of them.
import type { OrchestrationDb } from '../orchestration-db'

/** Each found Dispatch's stamp, by id; null for one made before Runs were stamped. */
export function readDispatchStarters(
  db: OrchestrationDb,
  dispatchIds: readonly string[]
): Map<string, string | null> {
  if (dispatchIds.length === 0) {
    return new Map()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  const rows = db.db
    .prepare(
      `SELECT id, starter_person FROM dispatch_contexts
        WHERE id IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(dispatchIds)) as { id: string; starter_person: string | null }[]
  return new Map(rows.map((row) => [row.id, row.starter_person]))
}

/** Each Task's first Dispatch's stamp (the attempt that made its workspace, which a later retry by
 *  someone else does not change), by Task id; absent for a Task with none. */
export function readTaskCreatorStarters(
  db: OrchestrationDb,
  taskIds: readonly string[]
): Map<string, string | null> {
  if (taskIds.length === 0) {
    return new Map()
  }
  // One index seek per Task (idx_dispatch_task), in one native call.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  const rows = db.db
    .prepare(
      `SELECT requested.value AS task_id,
              (SELECT starter_person FROM dispatch_contexts
                WHERE task_id = requested.value ORDER BY rowid ASC LIMIT 1) AS starter_person,
              EXISTS (SELECT 1 FROM dispatch_contexts WHERE task_id = requested.value) AS found
         FROM json_each(?) requested`
    )
    .all(JSON.stringify(taskIds)) as {
    task_id: string
    starter_person: string | null
    found: number
  }[]
  return new Map(rows.flatMap((row) => (row.found ? [[row.task_id, row.starter_person]] : [])))
}
