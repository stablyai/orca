import type { OrchestrationDb } from '../orchestration-db'

/** The mailboxes among `handles` that hold any mail, in the order given; one query, one index probe each. */
export function mailboxesHoldingMail(
  db: OrchestrationDb,
  handles: string[],
  runId?: string
): string[] {
  if (handles.length === 0) {
    return []
  }
  // Why: splitting runId keeps idx_messages_run_to_handle_sequence usable for each probe.
  const sql =
    runId == null
      ? 'SELECT h.value AS handle FROM json_each(?) h WHERE EXISTS (SELECT 1 FROM messages m WHERE m.to_handle = h.value) ORDER BY h.key'
      : 'SELECT h.value AS handle FROM json_each(?) h WHERE EXISTS (SELECT 1 FROM messages m WHERE m.run_id = ? AND m.to_handle = h.value) ORDER BY h.key'
  const args = runId == null ? [JSON.stringify(handles)] : [JSON.stringify(handles), runId]
  return db.db
    .prepare(sql)
    .all(...args)
    .map((row) => String(row?.handle))
}
