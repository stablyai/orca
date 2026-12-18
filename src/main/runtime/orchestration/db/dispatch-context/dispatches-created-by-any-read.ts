// Electron-free read-only creator query shared by the orchestration reader thread and OrchestrationDb.
import type { OrchestrationDbConnection } from '../orchestration-db'

/** A Dispatch and the chat or pane that created it. */
export type CreatedDispatch = {
  id: string
  creatorTopoSessionId: string | null
  creatorPaneKey: string | null
}

// Rank only rowids from the creator indexes. A Dispatch matching both creators counts once before LIMIT.
export const DISPATCHES_CREATED_BY_ANY_SQL = `
  WITH sessions AS (
    SELECT rowid AS seq FROM dispatch_contexts INDEXED BY idx_dispatch_creator_topo_session_id
    WHERE creator_topo_session_id IN (SELECT value FROM json_each(?1))
    ORDER BY seq DESC LIMIT ?3
  ), panes AS (
    SELECT rowid AS seq FROM dispatch_contexts INDEXED BY idx_dispatch_creator_pane_key
    WHERE creator_pane_key IN (SELECT value FROM json_each(?2))
    ORDER BY seq DESC LIMIT ?3
  ), recent AS (
    SELECT seq FROM sessions UNION SELECT seq FROM panes
    ORDER BY seq DESC LIMIT ?3
  )
  SELECT id, creator_topo_session_id, creator_pane_key FROM dispatch_contexts
  WHERE rowid IN (
    SELECT seq FROM recent
    UNION ALL
    SELECT rowid FROM dispatch_contexts INDEXED BY idx_dispatch_active_creator_topo_session
    WHERE status IN ('pending', 'dispatched')
      AND creator_topo_session_id IN (SELECT value FROM json_each(?1))
    UNION ALL
    SELECT rowid FROM dispatch_contexts INDEXED BY idx_dispatch_creator_pane_key
    WHERE status IN ('pending', 'dispatched')
      AND creator_pane_key IN (SELECT value FROM json_each(?2))
  )
  ORDER BY id`

/** In one query: every unsettled Dispatch these chats or panes created, and their newest `recentLimit` of any status. */
export function listDispatchesCreatedByAny(
  this: OrchestrationDbConnection,
  creators: { topoSessionIds: readonly string[]; paneKeys: readonly string[] },
  recentLimit: number
): CreatedDispatch[] {
  if (creators.topoSessionIds.length === 0 && creators.paneKeys.length === 0) {
    return []
  }
  const rows = this.db
    .prepare(DISPATCHES_CREATED_BY_ANY_SQL)
    .all(JSON.stringify(creators.topoSessionIds), JSON.stringify(creators.paneKeys), recentLimit)
  return rows.flatMap((row) =>
    typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string'
      ? [
          {
            id: row.id,
            creatorTopoSessionId:
              'creator_topo_session_id' in row && typeof row.creator_topo_session_id === 'string'
                ? row.creator_topo_session_id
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
