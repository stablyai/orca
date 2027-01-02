import type Database from '../../../../sqlite/sync-database'
import { generateId } from '../generated-id'

/** Pre-v23 terminals predate ownership proof, so their historical resources remain external. */
export function backfillWorkerTerminalResources(db: Database.Database): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT lists these exact columns from worker_dispatches and dispatch_contexts.
  const rows = db
    .prepare(
      `SELECT w.dispatch_id, w.worktree_id, w.agent_terminal_handle,
            d.assignee_pane_key, d.process_incarnation
       FROM worker_dispatches w
       JOIN dispatch_contexts d ON d.id = w.dispatch_id
      WHERE w.agent_terminal_handle IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = w.dispatch_id)
        AND NOT EXISTS (
          SELECT 1 FROM worker_terminal_resources r WHERE r.owner_dispatch_id = w.dispatch_id
        )`
    )
    .all() as {
    dispatch_id: string
    worktree_id: string | null
    agent_terminal_handle: string
    assignee_pane_key: string | null
    process_incarnation: string | null
  }[]
  const insert = db.prepare(
    `INSERT INTO worker_terminal_resources (
     id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
     pane_key, process_incarnation, ownership_state, release_state, retained_reason
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const row of rows) {
    insert.run(
      generateId('wtr'),
      row.dispatch_id,
      row.dispatch_id,
      row.worktree_id,
      row.agent_terminal_handle,
      row.assignee_pane_key,
      row.process_incarnation,
      'external',
      'retained',
      'legacy_ambiguous'
    )
  }
}
