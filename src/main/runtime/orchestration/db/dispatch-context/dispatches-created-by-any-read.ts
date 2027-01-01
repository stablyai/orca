// Electron-free read-only creator query shared by the orchestration reader thread and OrchestrationDb.
import { workerTitleMatcher } from '#shared/orchestration/workers/worker-title-search'
import type {
  SqliteStatement,
  SqliteBindings,
  SqliteRow
} from '../../../../sqlite/sqlite-statement'
import {
  ALL_SESSION_DISPATCHES,
  SESSION_DISPATCHES,
  projectSessionDispatches,
  type SessionDispatches
} from '../remote-owned/remote-session-workers'
import { REMOTE_WORKER_DOCK_SOURCES_SQL } from '../remote-owned/remote-worker-dock-candidate'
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

/** The newest `limit` rows whose title matches, or the one with that id. */
function* searchedRows(
  rows: Iterable<SqliteRow>,
  query: string,
  limit: number
): Generator<SqliteRow> {
  // Matched here, not in SQL, whose lower() folds only ASCII.
  const matches = workerTitleMatcher(query)
  let found = 0
  for (const row of rows) {
    if (row.id === query || (typeof row.title === 'string' && matches?.(row.title))) {
      yield row
      found += 1
      if (found >= limit) {
        return
      }
    }
  }
}

export type DispatchCreators =
  | { orcaSessionIds: readonly string[]; paneKeys: readonly string[] }
  | { remoteDockSessions: readonly string[] }
export type StreamSessionRows = (
  statement: SqliteStatement,
  ...args: SqliteBindings
) => Iterable<SqliteRow>
type SessionCreator = {
  session: string
  connectorOnly: boolean
  /** Instead of the open and recent ones, those of any age this finds. */
  query?: string
  stream?: StreamSessionRows
}

export function listDispatchesCreatedByAny(
  connection: OrchestrationDbConnection,
  creators: SessionCreator,
  recentLimit: number
): SessionDispatches
/** Every unsettled Dispatch these chats or panes created and their newest Dispatches of any status. */
export function listDispatchesCreatedByAny(
  connection: OrchestrationDbConnection,
  creators: DispatchCreators,
  recentLimit: number
): CreatedDispatch[]
export function listDispatchesCreatedByAny(
  connection: OrchestrationDbConnection,
  creators: DispatchCreators | SessionCreator,
  recentLimit: number
): CreatedDispatch[] | SessionDispatches {
  if (
    'paneKeys' in creators &&
    creators.orcaSessionIds.length === 0 &&
    creators.paneKeys.length === 0
  ) {
    return []
  }
  const query =
    'session' in creators
      ? {
          sql: creators.query ? ALL_SESSION_DISPATCHES : SESSION_DISPATCHES,
          args: [creators.session, recentLimit, Number(creators.connectorOnly)]
        }
      : 'remoteDockSessions' in creators
        ? {
            sql: REMOTE_WORKER_DOCK_SOURCES_SQL,
            args: [JSON.stringify(creators.remoteDockSessions)]
          }
        : {
            sql: DISPATCHES_CREATED_BY_ANY_SQL,
            args: [
              JSON.stringify(creators.orcaSessionIds),
              JSON.stringify(creators.paneKeys),
              recentLimit
            ]
          }
  const statement = connection.db.prepare(query.sql)
  const rows =
    'session' in creators && creators.stream
      ? creators.stream(statement, ...query.args)
      : statement.all(...query.args)
  if ('session' in creators) {
    return projectSessionDispatches(
      creators.query ? searchedRows(rows, creators.query, recentLimit) : rows
    )
  }
  const dispatches: CreatedDispatch[] = []
  for (const row of rows) {
    if (typeof row !== 'object' || row === null || !('id' in row) || typeof row.id !== 'string') {
      continue
    }
    dispatches.push({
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
        'creator_turn_source' in row && row.creator_turn_source === 'connector' ? 'connector' : null
    })
  }
  return dispatches
}
