// The owner inbox's badge read: open entries counted by the fields a source key is built from, no bodies.
import type { OwnerInboxOpenCount } from '../../../../../shared/owner-inbox/owner-inbox-open-counts'
import type { OrchestrationDb } from '../orchestration-db'

type OpenCountRow = {
  worktree_id: string | null
  pane_key: string | null
  orca_session_id: string | null
  count: number
}

export function countOpenOwnerInboxEntries(db: OrchestrationDb): OwnerInboxOpenCount[] {
  // A session's entries are one group whatever pane they came from: a source key reads the pane only without one.
  const rows = db.db
    .prepare(
      `SELECT worktree_id, orca_session_id,
              CASE WHEN orca_session_id IS NULL THEN pane_key END AS pane_key,
              COUNT(*) AS count
       FROM owner_inbox_entries
       WHERE state = 'open'
       GROUP BY worktree_id, orca_session_id, CASE WHEN orca_session_id IS NULL THEN pane_key END`
    )
    .all()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT above names exactly OpenCountRow's columns.
  return (rows as OpenCountRow[]).map((row) => ({
    worktreeId: row.worktree_id,
    paneKey: row.pane_key,
    orcaSessionId: row.orca_session_id,
    count: row.count
  }))
}
