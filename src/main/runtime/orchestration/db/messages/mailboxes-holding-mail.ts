import type { OrchestrationDbConnection } from '../orchestration-db'

/** The mailboxes among `mailboxes` that hold any mail, read or not, in the order given. */
export function readMailboxesHoldingMail(
  connection: OrchestrationDbConnection,
  { mailboxes, runId }: { mailboxes: readonly string[]; runId?: string }
): string[] {
  // Why: an `(? IS NULL OR run_id = ?)` predicate hides the run and mailbox index.
  const inRun = runId === undefined ? '' : 'AND run_id = ?'
  return connection.db
    .prepare(
      `SELECT value FROM json_each(?)
        WHERE EXISTS (SELECT 1 FROM messages WHERE to_handle = value ${inRun})
        ORDER BY key`
    )
    .all(JSON.stringify(mailboxes), ...(runId === undefined ? [] : [runId]))
    .map((row) => String(row.value))
}
