import type { OrchestrationDb } from '../orchestration-db'

/** The mailboxes among `handles` that hold any mail, in the order given; one query. */
export function mailboxesHoldingMail(
  db: OrchestrationDb,
  handles: string[],
  runId?: string
): string[] {
  if (handles.length === 0) {
    return []
  }
  const marks = handles.map(() => '?').join(',')
  const sql =
    runId == null
      ? `SELECT DISTINCT to_handle FROM messages WHERE to_handle IN (${marks})`
      : `SELECT DISTINCT to_handle FROM messages WHERE run_id = ? AND to_handle IN (${marks})`
  const held = new Set(
    db.db
      .prepare(sql)
      .all(...(runId == null ? handles : [runId, ...handles]))
      .map((row) => row?.to_handle)
  )
  return handles.filter((handle) => held.has(handle))
}
