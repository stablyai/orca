// Electron-free read-only creator query shared by the orchestration reader thread and OrchestrationDb.
import { workerTitleMatcher } from '#shared/orchestration/workers/worker-title-search'
import type { DispatchContextRow } from '../orchestration-records'
import type { OrchestrationDbConnection } from '../orchestration-db'

/** A Dispatch and the chat or pane that created it. */
export type CreatedDispatch = {
  id: string
  creatorOrcaSessionId: string | null
  creatorPaneKey: string | null
  creatorTurnSource?: DispatchContextRow['creator_turn_source']
}

// Rank only rowids from the creator indexes. A Dispatch matching both creators counts once before LIMIT.
export const DISPATCHES_CREATED_BY_ANY_SQL = `
  WITH sessions AS (
    SELECT rowid AS seq FROM dispatch_contexts INDEXED BY idx_dispatch_creator_orca_session_id
    WHERE creator_orca_session_id IN (SELECT value FROM json_each(?1))
    ORDER BY seq DESC LIMIT ?3
  ), panes AS (
    SELECT rowid AS seq FROM dispatch_contexts INDEXED BY idx_dispatch_creator_pane_key
    WHERE creator_pane_key IN (SELECT value FROM json_each(?2))
    ORDER BY seq DESC LIMIT ?3
  ), recent AS (
    SELECT seq FROM sessions UNION SELECT seq FROM panes
    ORDER BY seq DESC LIMIT ?3
  )
  SELECT id, creator_orca_session_id, creator_pane_key, creator_turn_source FROM dispatch_contexts
  WHERE rowid IN (
    SELECT seq FROM recent
    UNION ALL
    SELECT rowid FROM dispatch_contexts INDEXED BY idx_dispatch_active_creator_orca_session
    WHERE status IN ('pending', 'dispatched')
      AND creator_orca_session_id IN (SELECT value FROM json_each(?1))
    UNION ALL
    SELECT rowid FROM dispatch_contexts INDEXED BY idx_dispatch_creator_pane_key
    WHERE status IN ('pending', 'dispatched')
      AND creator_pane_key IN (SELECT value FROM json_each(?2))
  )
  ORDER BY rowid DESC`

// Titles come from the tasks display index, so no wide Task row is read. Binds the same three values.
const TITLED_DISPATCHES_CREATED_BY_ANY_SQL = `
  SELECT d.id, d.creator_orca_session_id, d.creator_pane_key, d.creator_turn_source,
    COALESCE(t.task_title, t.display_name, d.task_id) AS title
  FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id
  WHERE ?3 > 0 AND d.rowid IN (
    SELECT rowid FROM dispatch_contexts INDEXED BY idx_dispatch_creator_orca_session_id
    WHERE creator_orca_session_id IN (SELECT value FROM json_each(?1))
    UNION
    SELECT rowid FROM dispatch_contexts INDEXED BY idx_dispatch_creator_pane_key
    WHERE creator_pane_key IN (SELECT value FROM json_each(?2))
  )
  ORDER BY d.rowid DESC`

/** In one query: every unsettled Dispatch these chats or panes created, and their newest `recentLimit` of any status, newest first.
 *  With `titleQuery`, instead their newest `recentLimit` of any age whose title matches, or the one with that id. */
export function listDispatchesCreatedByAny(
  connection: OrchestrationDbConnection,
  creators: { orcaSessionIds: readonly string[]; paneKeys: readonly string[] },
  recentLimit: number,
  titleQuery?: string
): CreatedDispatch[] {
  if (creators.orcaSessionIds.length === 0 && creators.paneKeys.length === 0) {
    return []
  }
  const matches = titleQuery ? workerTitleMatcher(titleQuery) : null
  const all = connection.db
    .prepare(matches ? TITLED_DISPATCHES_CREATED_BY_ANY_SQL : DISPATCHES_CREATED_BY_ANY_SQL)
    .all(JSON.stringify(creators.orcaSessionIds), JSON.stringify(creators.paneKeys), recentLimit)
  // Matched here, not in SQL, whose lower() folds only ASCII.
  const rows = matches
    ? all
        .filter(
          (row) =>
            typeof row === 'object' &&
            row !== null &&
            (('id' in row && row.id === titleQuery) ||
              ('title' in row && typeof row.title === 'string' && matches(row.title)))
        )
        .slice(0, recentLimit)
    : all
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
                : null,
            creatorTurnSource:
              'creator_turn_source' in row && row.creator_turn_source === 'connector'
                ? 'connector'
                : null
          }
        ]
      : []
  )
}
