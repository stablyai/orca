import type { OrchestrationDb } from '../orchestration-db'

/** Whether Orca tied this Dispatch to its question because it was the only one open; nobody asked. */
export function isQuestionLinkInferred(db: OrchestrationDb['db'], dispatchId: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM worker_dispatches WHERE dispatch_id = ? AND json_valid(start_options)
         AND json_extract(start_options, '$.questionInferred') = 1`
      )
      .get(dispatchId) !== undefined
  )
}

/** A link someone asked for replaces the inferred one. */
export function clearInferredQuestionLink(db: OrchestrationDb['db'], dispatchId: string): void {
  if (isQuestionLinkInferred(db, dispatchId)) {
    db.prepare(
      `UPDATE worker_dispatches SET start_options = json_remove(start_options, '$.questionInferred')
       WHERE dispatch_id = ?`
    ).run(dispatchId)
  }
}
