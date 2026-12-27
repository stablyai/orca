import { OrchestrationStore } from '../orchestration-store'
import { listSessionDispatchesForPresentation } from './dispatch-presentation'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { DispatchContextRow } from '../orchestration-records'
import {
  DISPATCH_PANE_KEY_MATCH_SUFFIX_SQL,
  isEquivalentPaneKey,
  paneKeyMatchSuffix
} from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'
import {
  DISPATCH_CONTEXT_COLUMN_LIST,
  DISPATCH_CONTEXT_COLUMNS,
  selectColumns
} from '../row-column-lists'
import {
  activeDispatchMailboxBranch,
  equivalentDispatchMailboxOwners
} from '../dispatch-mailbox-selection'

// Hoist explicit projections so graph-publish queries hit the statement cache; newest first, since
// one handle can hold several active Dispatches.
const assigneeSql = (where: string, status: string) =>
  `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts
       WHERE ${where} ${status} ORDER BY rowid DESC LIMIT 1`
const BY_PANE_SUFFIX = `assignee_pane_key IS NOT NULL AND instr(assignee_pane_key, ':') > 1
         AND ${DISPATCH_PANE_KEY_MATCH_SUFFIX_SQL} = ?`
const assigneeLookups = (status: string) => ({
  // Unary + on the binding avoids recompiling ordered reads when the handle changes.
  byHandle: assigneeSql('assignee_handle = +?', status),
  byPaneKey: assigneeSql('assignee_pane_key = ?', status),
  byPaneSuffix: assigneeSql(BY_PANE_SUFFIX, status)
})
const ASSIGNEE_SQL = {
  active: assigneeLookups("AND status IN ('pending', 'dispatched')"),
  latest: assigneeLookups('')
}

/** Whether this handle or pane was given the Dispatch, whatever its status. */
export function isDispatchAssignee(
  dispatch: Pick<DispatchContextRow, 'assignee_handle' | 'assignee_pane_key'>,
  handle: string,
  paneKey: string | null | undefined
): boolean {
  if (
    paneKey &&
    dispatch.assignee_pane_key &&
    isEquivalentPaneKey(dispatch.assignee_pane_key, paneKey)
  ) {
    return true
  }
  return handle === dispatch.assignee_handle && (!paneKey || !dispatch.assignee_pane_key)
}

function findDispatchForAssignee(
  db: OrchestrationDb,
  kind: keyof typeof ASSIGNEE_SQL,
  handle: string | null,
  paneKey: string | undefined
): DispatchContextRow | undefined {
  const sql = ASSIGNEE_SQL[kind]
  const read = (statement: string, value: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each statement selects the schema-pinned Dispatch projection.
    db.db.prepare(statement).get(value) as DispatchContextRow | undefined
  const byHandle = handle === null ? undefined : read(sql.byHandle, handle)
  if (byHandle || !paneKey) {
    return byHandle
  }
  const exactPane = read(sql.byPaneKey, paneKey)
  if (exactPane || !parsePaneKey(paneKey)) {
    return exactPane
  }
  return read(sql.byPaneSuffix, paneKeyMatchSuffix(paneKey))
}

export class DispatchLookupStore extends OrchestrationStore {
  hasRecordedStructuredWorkerSession(session: string, process: string): boolean {
    return Boolean(
      this.db
        .prepare(`SELECT 1 FROM dispatch_contexts
    WHERE assignee_orca_session_id = ? AND process_incarnation = ? LIMIT 1`)
        .get(session, process)
    )
  }

  /** Each session's latest Dispatch, unless it is still active; one index seek per session. */
  latestSettledAssignments(
    sessions: readonly string[]
  ): (DispatchContextRow & { presentation_order: number })[] {
    const rows = this.db
      .prepare(
        `SELECT d.rowid AS presentation_order, ${selectColumns(DISPATCH_CONTEXT_COLUMNS, 'd')}
      FROM json_each(?) requested JOIN dispatch_contexts d ON d.rowid = (
        SELECT rowid FROM dispatch_contexts WHERE assignee_orca_session_id = requested.value
        ORDER BY rowid DESC LIMIT 1
      ) WHERE d.status NOT IN ('pending', 'dispatched')`
      )
      .all(JSON.stringify(sessions))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every Dispatch column plus its SQLite rowid is selected above.
    return rows as (DispatchContextRow & { presentation_order: number })[]
  }

  getActiveDispatchForTerminal(
    handle: string,
    // Pane identity still resolves Dispatches after handle remint.
    assigneePaneKey?: string
  ): DispatchContextRow | undefined {
    return this.findActiveDispatchForAssignee(handle, assigneePaneKey)
  }

  /** A pane's newest active Dispatch, for a pane whose terminal has no handle issued yet. */
  getActiveDispatchForPane(paneKey: string): DispatchContextRow | undefined {
    return findDispatchForAssignee(this.orchestration, 'active', null, paneKey)
  }

  /** Cache emptiness to skip per-terminal queries; inserts set true and resets invalidate it. */
  hasAnyDispatchContexts(): boolean {
    if (this.orchestration.hasAnyDispatchContextsCache === undefined) {
      const row = this.db.prepare('SELECT 1 FROM dispatch_contexts LIMIT 1').get()
      this.orchestration.hasAnyDispatchContextsCache = row !== undefined
    }
    return this.orchestration.hasAnyDispatchContextsCache
  }

  getActiveDispatchForIdentity(handle: string, paneKey?: string): DispatchContextRow | undefined {
    return this.findActiveDispatchForAssignee(handle, paneKey)
  }

  getActiveDispatchMailboxOwners(handle: string, paneKey?: string): DispatchContextRow[] {
    const byHandle = this.activeAssignedRows('assignee_handle = ?', handle)
    if (activeDispatchMailboxBranch(byHandle, paneKey) === 'handle') {
      return byHandle
    }
    const byExactPane = this.activeAssignedRows('assignee_pane_key = ?', paneKey!)
    if (activeDispatchMailboxBranch(byHandle, paneKey, byExactPane) === 'pane') {
      return byExactPane
    }
    const byPaneSuffix = this.activeAssignedRows(BY_PANE_SUFFIX, paneKeyMatchSuffix(paneKey!))
    return equivalentDispatchMailboxOwners(byPaneSuffix, paneKey!)
  }

  private activeAssignedRows(where: string, assignee: string): DispatchContextRow[] {
    const rows = this.db
      .prepare(
        `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts
       WHERE ${where} AND status IN ('pending', 'dispatched')
       ORDER BY rowid DESC`
      )
      .all(assignee)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DISPATCH_CONTEXT_COLUMN_LIST names every column of DispatchContextRow, enabling SyncDatabase statement caching.
    return rows as DispatchContextRow[]
  }

  isDispatchMessageSender(params: {
    dispatchId: string
    handle: string
    paneKey?: string | null
    allowCanonicalDispatchHandle?: boolean
  }): boolean {
    const dispatch = this.orchestration.dispatches.getDispatchContextById(params.dispatchId)
    if (!dispatch || !['pending', 'dispatched'].includes(dispatch.status)) {
      return false
    }
    if (params.allowCanonicalDispatchHandle && params.handle === `dispatch:${dispatch.id}`) {
      return true
    }
    return isDispatchAssignee(dispatch, params.handle, params.paneKey)
  }

  findActiveDispatchForAssignee(
    assigneeHandle: string,
    assigneePaneKey?: string
  ): DispatchContextRow | undefined {
    return findDispatchForAssignee(this.orchestration, 'active', assigneeHandle, assigneePaneKey)
  }

  /** The newest Dispatch, settled or not; with a pane, also after the handle was reminted. */
  getLatestDispatchForTerminal(handle: string, paneKey?: string): DispatchContextRow | undefined {
    return findDispatchForAssignee(this.orchestration, 'latest', handle, paneKey)
  }

  /** Helpers this Dispatch started that have not settled; their reports wake their creator. */
  hasOpenHelperDispatch(dispatchId: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM dispatch_contexts
         WHERE creator_dispatch_id = ? AND status IN ('pending', 'dispatched') LIMIT 1`
        )
        .get(dispatchId) !== undefined
    )
  }

  listSessionDispatchesForPresentation(
    now: number,
    sessions?: readonly string[]
  ): { dispatch: DispatchContextRow; order: number }[] {
    return listSessionDispatchesForPresentation(this.orchestration, now, sessions)
  }
}
