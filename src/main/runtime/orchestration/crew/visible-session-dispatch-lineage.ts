import type { OrchestrationDb } from '../db/orchestration-db'
import type { DispatchContextRow } from '../db/orchestration-records'
import { DISPATCH_CONTEXT_COLUMNS, selectColumns } from '../db/row-column-lists'
import type { AgentSessionRecordReader } from '../addressing/session-lineage/structured-session-lineage'

export type SessionPresentationDispatch = {
  dispatch: DispatchContextRow
  order: number
  lineageOnly?: true
}

export function sessionLineageIds(
  records: AgentSessionRecordReader | null,
  sessions: readonly string[]
): string[] {
  const ids = new Set(sessions)
  for (const id of ids) {
    for (const predecessor of records?.listClearedFrom?.(id) ?? []) {
      ids.add(predecessor)
    }
  }
  // Old record readers have no predecessor index; retain their existing point-read compatibility.
  if (records && !records.listClearedFrom) {
    for (const record of records.listRecords()) {
      ids.add(record.sessionId)
    }
  }
  return [...ids]
}

/** The latest assignment of an open native chat stays its lineage after activity expires. */
export function visibleSessionDispatchLineage(
  db: OrchestrationDb | null,
  records: AgentSessionRecordReader | null,
  resolve: (id: string) => string,
  current: ReadonlyMap<string, SessionPresentationDispatch>,
  sessions?: readonly string[]
): SessionPresentationDispatch[] {
  if (!db?.db || !records?.listVisibleSessionIds || !records.listClearedFrom) {
    return []
  }
  const requested = sessions ? new Set(sessions.map(resolve)) : null
  const visible = records.listVisibleSessionIds().filter((id) => {
    const pane = resolve(id)
    return !current.has(pane) && (!requested || requested.has(pane)) && records.getRecord(id)
  })
  const ids = sessionLineageIds(records, visible)
  if (ids.length === 0) {
    return []
  }
  // One equality-index seek per visible session/predecessor, not a scan of completed history.
  const rows = db.db
    .prepare(`SELECT d.rowid AS presentation_order, ${selectColumns(DISPATCH_CONTEXT_COLUMNS, 'd')}
      FROM json_each(?) requested JOIN dispatch_contexts d ON d.rowid = (
        SELECT rowid FROM dispatch_contexts WHERE assignee_orca_session_id = requested.value
        ORDER BY rowid DESC LIMIT 1
      ) WHERE d.status NOT IN ('pending', 'dispatched')`)
    .all(JSON.stringify(ids))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every Dispatch column plus its SQLite rowid is selected above.
  return (rows as (DispatchContextRow & { presentation_order: number })[]).map(
    ({ presentation_order, ...dispatch }) => ({
      dispatch,
      order: presentation_order,
      lineageOnly: true
    })
  )
}
