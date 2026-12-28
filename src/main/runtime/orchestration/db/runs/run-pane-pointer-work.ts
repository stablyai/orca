import type { OrchestrationDb } from '../orchestration-db'
import {
  isEquivalentPaneKey,
  RUN_PANE_KEY_MATCH_SUFFIX_SQL,
  paneKeyMatchSuffix
} from '../pane-key-match'
import { sharedRunBindings } from './shared-run-coordinators'

// Only Runs whose mailbox has unread mail undelivered or held by a pointer reservation (getMailboxesWithPointerWork).
const RUNS_WITH_POINTER_WORK_BOUND_TO_PANE_SQL = `SELECT id, coordinator_pane_key FROM runs
         WHERE coordinator_pane_key IS NOT NULL AND legacy = 0 AND shared = 0
           AND ${RUN_PANE_KEY_MATCH_SUFFIX_SQL} = ?
           AND EXISTS (SELECT 1 FROM messages
             WHERE to_handle = 'run:' || runs.id AND read = 0
               AND delivery_contract = 'current_delivery'
               AND (delivered_at IS NULL OR pointer_enter_pending > 0))
         ORDER BY rowid DESC`

/** Ids of the Runs bound to the pane whose mailbox has pointer work, newest first; Runs without mail are not read. */
export function runIdsWithPointerWorkBoundToPane(db: OrchestrationDb, paneKey: string): string[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query projects these two run columns.
  const rows = db.db
    .prepare(RUNS_WITH_POINTER_WORK_BOUND_TO_PANE_SQL)
    .all(paneKeyMatchSuffix(paneKey)) as { id: string; coordinator_pane_key: string | null }[]
  const ids = rows
    .filter(
      (run) =>
        run.coordinator_pane_key !== null && isEquivalentPaneKey(run.coordinator_pane_key, paneKey)
    )
    .map((run) => run.id)
  const shared = sharedRunBindings(db, { paneKey, terminalHandle: null, orcaSessionId: null })
  if (shared.length === 0) {
    return ids
  }
  const sharedMailboxes = shared.map((binding) => `run:${binding.run_id}`)
  const withMail = db.mailboxPointers.getMailboxesWithPointerWork(sharedMailboxes)
  const combined = [
    ...ids,
    ...sharedMailboxes.filter((mailbox) => withMail.has(mailbox)).map((mailbox) => mailbox.slice(4))
  ]
  return db.db
    .prepare('SELECT id FROM runs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC')
    .all(JSON.stringify(combined))
    .flatMap((row) => (typeof row.id === 'string' ? [row.id] : []))
}
