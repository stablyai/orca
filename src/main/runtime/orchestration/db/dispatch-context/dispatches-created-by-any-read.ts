// Electron-free read-only creator query shared by the orchestration reader thread and OrchestrationDb.
import type { OrchestrationDbConnection } from '../orchestration-db'

/** A Dispatch and the chat or pane that created it. */
export type CreatedDispatch = {
  id: string
  creatorOrcaSessionId: string | null
  creatorPaneKey: string | null
}

// Each creator column is matched through its own index; ids arrive as one JSON array, so no variable limit.
export const DISPATCHES_CREATED_BY_ANY_SQL = `
  WITH created AS (
    SELECT rowid AS seq, id, status, creator_orca_session_id, creator_pane_key FROM dispatch_contexts
    WHERE creator_orca_session_id IN (SELECT value FROM json_each(?1))
    UNION ALL
    SELECT rowid AS seq, id, status, creator_orca_session_id, creator_pane_key FROM dispatch_contexts
    WHERE creator_pane_key IN (SELECT value FROM json_each(?2))
      AND (creator_orca_session_id IS NULL OR creator_orca_session_id NOT IN (SELECT value FROM json_each(?1)))
  )
  SELECT id, creator_orca_session_id, creator_pane_key FROM created
  WHERE status IN ('pending', 'dispatched')
  UNION
  SELECT id, creator_orca_session_id, creator_pane_key FROM (
    SELECT * FROM created ORDER BY seq DESC LIMIT ?3
  )`

/** In one query: every unsettled Dispatch these chats or panes created, and their newest `recentLimit` of any status. */
export function listDispatchesCreatedByAny(
  this: OrchestrationDbConnection,
  creators: { orcaSessionIds: readonly string[]; paneKeys: readonly string[] },
  recentLimit: number
): CreatedDispatch[] {
  if (creators.orcaSessionIds.length === 0 && creators.paneKeys.length === 0) {
    return []
  }
  const rows = this.db
    .prepare(DISPATCHES_CREATED_BY_ANY_SQL)
    .all(JSON.stringify(creators.orcaSessionIds), JSON.stringify(creators.paneKeys), recentLimit)
  return rows.flatMap((row) =>
    typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string'
      ? [
          {
            id: row.id,
            creatorOrcaSessionId:
              'creator_orca_session_id' in row && typeof row.creator_orca_session_id === 'string'
                ? row.creator_orca_session_id
                : null,
            creatorPaneKey:
              'creator_pane_key' in row && typeof row.creator_pane_key === 'string'
                ? row.creator_pane_key
                : null
          }
        ]
      : []
  )
}
