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
import { DISPATCH_CONTEXT_COLUMN_LIST } from '../row-column-lists'
import { WORKER_SETTLED_STATES } from '../../terminal-authority/release/worker-terminal-ownership'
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
    const rawByHandle = this.db
      .prepare(
        `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts
       WHERE assignee_handle = ? AND status IN ('pending', 'dispatched')
       ORDER BY rowid DESC`
      )
      .all(handle)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DISPATCH_CONTEXT_COLUMN_LIST names every column of DispatchContextRow, enabling SyncDatabase statement caching.
    const byHandle = rawByHandle as DispatchContextRow[]
    if (activeDispatchMailboxBranch(byHandle, paneKey) === 'handle') {
      return byHandle
    }

    const rawByExactPane = this.db
      .prepare(
        `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts
       WHERE assignee_pane_key = ? AND status IN ('pending', 'dispatched')
       ORDER BY rowid DESC`
      )
      .all(paneKey!)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DISPATCH_CONTEXT_COLUMN_LIST names every column of DispatchContextRow, enabling SyncDatabase statement caching.
    const byExactPane = rawByExactPane as DispatchContextRow[]
    if (activeDispatchMailboxBranch(byHandle, paneKey, byExactPane) === 'pane') {
      return byExactPane
    }
    const rawByPaneSuffix = this.db
      .prepare(
        `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts
         WHERE assignee_pane_key IS NOT NULL
           AND status IN ('pending', 'dispatched') AND instr(assignee_pane_key, ':') > 1
           AND ${DISPATCH_PANE_KEY_MATCH_SUFFIX_SQL} = ?
         ORDER BY rowid DESC`
      )
      .all(paneKeyMatchSuffix(paneKey!))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DISPATCH_CONTEXT_COLUMN_LIST names every column of DispatchContextRow, enabling SyncDatabase statement caching.
    const byPaneSuffix = rawByPaneSuffix as DispatchContextRow[]
    return equivalentDispatchMailboxOwners(byPaneSuffix, paneKey!)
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

  /** An attached agent whose worker still runs: its idle turns wait on that worker, not the coordinator. */
  hasRunningAttachedParent(dispatchId: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM worker_attachments a
         JOIN worker_dispatches w ON w.dispatch_id = a.parent_dispatch_id
         WHERE a.dispatch_id = ? AND w.state NOT IN (${WORKER_SETTLED_STATES.map(() => '?').join(', ')})`
        )
        .get(dispatchId, ...WORKER_SETTLED_STATES) !== undefined
    )
  }

  listSessionDispatchesForPresentation(
    now: number,
    sessions?: readonly string[]
  ): { dispatch: DispatchContextRow; order: number }[] {
    return listSessionDispatchesForPresentation(this.orchestration, now, sessions)
  }
}
