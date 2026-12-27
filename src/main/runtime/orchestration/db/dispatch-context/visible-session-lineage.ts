import type { OrchestrationDbConnection } from '../orchestration-db'
import type { DispatchContextRow } from '../orchestration-records'
import { DISPATCH_CONTEXT_COLUMNS, selectColumns } from '../row-column-lists'

/** Fetch the latest settled assignment only if it has not been superseded by live work. */
export function latestSettledAssignments(db: OrchestrationDbConnection, ids: readonly string[]) {
  if (!ids.length) {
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
  return rows as (DispatchContextRow & { presentation_order: number })[]
}
