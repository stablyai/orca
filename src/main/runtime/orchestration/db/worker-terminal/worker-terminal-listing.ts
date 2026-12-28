import {
  workerWorkspace,
  type WorkerWorkspace
} from '#shared/orchestration/workers/worker-workspace'
import { OrchestrationStore } from '../orchestration-store'
import type { DispatchStatus } from '../orchestration-records'
import type { WorkerAutoCloseState } from '../../../../../shared/orchestration/workers/worker-auto-close'
import type { TerminalExitCause } from '../../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  deriveWorkerTerminalListState,
  type WorkerDispatchListState,
  type WorkerTerminalResourceRow,
  type WorkerTerminalListState
} from '../../terminal-authority/release/worker-terminal-ownership'

import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { WORKER_TERMINAL_RESOURCE_COLUMN_LIST } from '../row-column-lists'
import {
  getWorkerAttentionFacts,
  getWorkerAttentionFactsForDispatches,
  type WorkerAttentionFacts
} from './worker-terminal-attention-query'
import {
  countWorkerTerminalInventory,
  selectMatchingTerminalStateRowIds,
  WORKER_TERMINAL_HANDED_ON_TO_SQL,
  type WorkerTerminalInventoryParams
} from './worker-terminal-inventory-counts'
import {
  getWorkerTerminalListingSnapshot,
  getWorkerTerminalOrderingKey,
  readFormerlyOwnedResources,
  readOwnedResources
} from './worker-terminal-listing-resources'
import {
  allowWorkerTerminalAutoClose,
  getWorkerAutoCloseState,
  keepWorkerTerminalOpen
} from './worker-terminal-user-keep'
import { listWorkerReportWaitCandidates } from './worker-report-wait-candidates'

/** `databaseId` is the real order key; the timestamp fields only satisfy pre-v3 cursors. */
export type WorkerTerminalOrderingKey = {
  createdAt: string
  dispatchId: string
  databaseId?: number
}
export type WorkerTerminalListingSnapshot =
  | { databaseId: number }
  | { createdAt: string; dispatchId: string }

export const WORKER_LIST_CURSOR_EXPIRED_MESSAGE =
  'The worker inventory changed destructively while paging. Restart without --cursor.'

/** The anchor must still belong to the filtered set. An anchor from another Run resolved to a
 *  rowid past this Run's rows, so the page read as a finished, empty inventory. */
function resolveAnchorRowId(
  connection: OrchestrationDbConnection,
  after: WorkerTerminalOrderingKey,
  runId: string | undefined
): number {
  const conditions = ['id = ?']
  const values: (string | number)[] = [after.dispatchId]
  if (runId) {
    conditions.push('run_id = ?')
    values.push(runId)
  }
  if (after.databaseId !== undefined) {
    conditions.push('rowid = ?')
    values.push(after.databaseId)
  }
  const anchor = connection.db
    .prepare(`SELECT rowid AS rowid FROM dispatch_contexts WHERE ${conditions.join(' AND ')}`)
    .get(...values)
  if (typeof anchor?.rowid !== 'number') {
    throw new OrchestrationError('worker_list_cursor_expired', WORKER_LIST_CURSOR_EXPIRED_MESSAGE)
  }
  return anchor.rowid
}

type WorkerTerminalListingParams = {
  includeDetails?: boolean
  runId?: string
  limit?: number
  after?: WorkerTerminalOrderingKey
  snapshot?: WorkerTerminalListingSnapshot
  terminalState?: WorkerTerminalListState
  dispatchIds?: string[]
}

type ListedWorkerTerminal = {
  taskTitle?: string
  placement?: WorkerWorkspace
  dispatchId: string
  taskId: string
  runId: string
  parentTaskId: string | null
  workerState: WorkerDispatchListState
  dispatchStatus: DispatchStatus
  workerStage: string | null
  agentTerminalHandle: string | null
  paneKey: string | null
  worktreeId: string | null
  terminalState: WorkerTerminalListState | null
  pendingInput: boolean
  pendingApproval: boolean
  terminationReason: TerminalExitCause['kind'] | null
  resource: WorkerTerminalResourceRow | null
  /** The follow-up its terminal went to, and the shared row it last held (null when none names it). */
  handedOn: { toDispatchId: string; resource: WorkerTerminalResourceRow | null } | null
  /** The paired Orca's name when its Run here coordinates this worker. */
  coordinatedFrom: string | null
  createdAt: string
  databaseId: number
}

function workspaceAtLaunch(worktreeId: string | null, effects: string | null): WorkerWorkspace {
  if (effects) {
    try {
      return workerWorkspace(worktreeId, JSON.parse(effects))
    } catch {
      // A damaged effect must not hide the dispatch.
    }
  }
  return workerWorkspace(worktreeId)
}

export function listWorkerTerminalResources(
  connection: OrchestrationDbConnection,
  params: WorkerTerminalListingParams = {}
): ListedWorkerTerminal[] {
  const orderExpression = 'COALESCE(w.created_at, d.created_at)'
  const where: string[] = []
  const values: (string | number)[] = []
  if (params.runId) {
    where.push('d.run_id = ?')
    values.push(params.runId)
  }
  if (params.dispatchIds) {
    if (params.dispatchIds.length === 0) {
      return []
    }
    where.push('d.id IN (SELECT value FROM json_each(?))')
    values.push(JSON.stringify(params.dispatchIds))
  }
  if (params.snapshot) {
    if ('databaseId' in params.snapshot) {
      where.push('d.rowid <= ?')
      values.push(params.snapshot.databaseId)
    } else {
      where.push(`(${orderExpression} < ? OR (${orderExpression} = ? AND d.id <= ?))`)
      values.push(params.snapshot.createdAt, params.snapshot.createdAt, params.snapshot.dispatchId)
    }
  }
  if (params.after) {
    // Fence and order by rowid; resolve old cursors from their anchor and reject missing anchors after reset.
    where.push('d.rowid < ?')
    values.push(resolveAnchorRowId(connection, params.after, params.runId))
  }
  let detailWhere = where
  let detailValues = values
  let detailLimit = params.limit
  if (params.terminalState) {
    // Push selective terminal-state filters into SQL with LIMIT instead of scanning all dispatches into JS.
    const pageRowIds = selectMatchingTerminalStateRowIds(
      connection,
      where,
      values,
      params.terminalState,
      detailLimit
    )
    if (pageRowIds.length === 0) {
      return []
    }
    detailWhere = ['d.rowid IN (SELECT value FROM json_each(?))']
    detailValues = [JSON.stringify(pageRowIds)]
    detailLimit = undefined
  }
  const limitClause = detailLimit === undefined ? '' : ' LIMIT ?'
  if (detailLimit !== undefined) {
    detailValues.push(detailLimit)
  }
  // Compute handed_on_to once per row (previously 3x correlated subqueries) and mask handle/pane in JS.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this cast is unchanged and matches every other row cast in db/; the gate flags it only because this diff edits the SELECT list inside its span.
  const rows = connection.db
    .prepare(
      `SELECT d.id AS dispatch_id,
              d.rowid AS database_id,
              ${orderExpression} AS created_at,
              COALESCE(w.state, 'unsupervised') AS worker_state,
              COALESCE(w.agent_terminal_handle, d.assignee_handle) AS raw_agent_terminal_handle,
              COALESCE(r.pane_key, d.assignee_pane_key) AS raw_pane_key,
              COALESCE(w.worktree_id, r.worktree_id) AS worktree_id,
              ${params.includeDetails ? 'COALESCE(t.task_title, t.display_name) AS task_title, w.effects,' : ''}
              w.stage AS worker_stage,
              ${WORKER_TERMINAL_HANDED_ON_TO_SQL} AS handed_on_to,
              t.parent_id AS parent_task_id,
              d.task_id, d.run_id, d.status AS dispatch_status,
              d.termination_reason,
              (SELECT home_label FROM peer_runs WHERE run_id = d.run_id) AS coordinated_from,
              EXISTS (
                SELECT 1 FROM question_threads q
                 WHERE q.dispatch_id = d.id AND q.status = 'pending'
              ) AS pending_input,
              EXISTS (
                SELECT 1 FROM decision_gates g
                 WHERE g.task_id = d.task_id AND g.status = 'pending'
              ) AS pending_approval
         FROM dispatch_contexts d
         LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
         LEFT JOIN tasks t ON t.id = d.task_id AND t.run_id = d.run_id
         LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = d.id
        ${detailWhere.length > 0 ? `WHERE ${detailWhere.join(' AND ')}` : ''}
        ORDER BY d.rowid DESC${limitClause}`
    )
    .all(...detailValues) as {
    dispatch_id: string
    worker_state: WorkerDispatchListState
    raw_agent_terminal_handle: string | null
    raw_pane_key: string | null
    worktree_id: string | null
    task_title: string | null
    effects: string | null
    worker_stage: string | null
    handed_on_to: string | null
    parent_task_id: string | null
    task_id: string
    run_id: string
    dispatch_status: DispatchStatus
    termination_reason: TerminalExitCause['kind'] | null
    pending_input: number
    pending_approval: number
    coordinated_from: string | null
    created_at: string
    database_id: number
  }[]
  const resourceByOwner = readOwnedResources(
    connection,
    rows.map((row) => row.dispatch_id)
  )
  const resourceByFormerOwner = readFormerlyOwnedResources(
    connection,
    rows.filter((row) => row.handed_on_to).map((row) => row.dispatch_id)
  )
  return rows.map((row) => {
    const resource = resourceByOwner.get(row.dispatch_id) ?? null
    const agentTerminalHandle = row.handed_on_to ? null : row.raw_agent_terminal_handle
    const paneKey = row.handed_on_to ? null : row.raw_pane_key
    return {
      dispatchId: row.dispatch_id,
      taskId: row.task_id,
      ...(params.includeDetails
        ? {
            taskTitle: row.task_title ?? undefined,
            placement: workspaceAtLaunch(row.worktree_id, row.effects)
          }
        : {}),
      runId: row.run_id,
      parentTaskId: row.parent_task_id,
      workerState: row.worker_state,
      dispatchStatus: row.dispatch_status,
      workerStage: row.worker_stage,
      agentTerminalHandle,
      paneKey,
      worktreeId: row.worktree_id,
      terminalState: deriveWorkerTerminalListState({
        workerState: row.worker_state,
        agentTerminalHandle,
        resource
      }),
      pendingInput: row.pending_input === 1,
      pendingApproval: row.pending_approval === 1,
      terminationReason: row.termination_reason,
      resource,
      handedOn: row.handed_on_to
        ? {
            toDispatchId: row.handed_on_to,
            resource: resourceByFormerOwner.get(row.dispatch_id) ?? null
          }
        : null,
      coordinatedFrom: row.coordinated_from,
      createdAt: row.created_at,
      databaseId: row.database_id
    }
  })
}

export class WorkerTerminalListingStore extends OrchestrationStore {
  listWorkerTerminalReleaseBacklog(limit?: number): WorkerTerminalResourceRow[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WORKER_TERMINAL_RESOURCE_COLUMN_LIST names every column of WorkerTerminalResourceRow.
    return this.db
      .prepare(
        `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST} FROM worker_terminal_resources
        WHERE release_state IN ('requested', 'releasing')
        ORDER BY release_requested_at ASC LIMIT ?`
      )
      .all(limit ?? -1) as WorkerTerminalResourceRow[]
  }

  keepWorkerTerminalOpen(paneKey: string): number {
    return keepWorkerTerminalOpen(this.orchestration, paneKey)
  }

  allowWorkerTerminalAutoClose(
    paneKey: string,
    restAt: (resource: WorkerTerminalResourceRow) => number | null
  ): number {
    return allowWorkerTerminalAutoClose(this.orchestration, paneKey, restAt)
  }

  getWorkerAutoCloseState(paneKey: string): WorkerAutoCloseState | null | undefined {
    return getWorkerAutoCloseState(this.orchestration, paneKey)
  }

  getWorkerAttentionFactsForDispatches(
    dispatchIds: readonly string[],
    authorityNow: number
  ): Map<string, WorkerAttentionFacts> {
    return getWorkerAttentionFactsForDispatches(this.orchestration, dispatchIds, authorityNow)
  }

  getWorkerAttentionFacts(dispatchId: string, authorityNow: number): WorkerAttentionFacts {
    return getWorkerAttentionFacts(this.orchestration, dispatchId, authorityNow)
  }

  countWorkerTerminalInventory(params: WorkerTerminalInventoryParams = {}): {
    total: number
    counts: Partial<Record<WorkerTerminalListState, number>>
  } {
    return countWorkerTerminalInventory(this.orchestration, params)
  }

  getWorkerTerminalListingSnapshot(runId?: string): { databaseId: number } | null {
    return getWorkerTerminalListingSnapshot(this.orchestration, runId)
  }

  getWorkerTerminalOrderingKey(
    dispatchId: string
  ): { createdAt: string; dispatchId: string; databaseId: number } | null {
    return getWorkerTerminalOrderingKey(this.orchestration, dispatchId)
  }

  listWorkerReportWaitCandidates(runId: string): string[][] {
    return listWorkerReportWaitCandidates(this.orchestration, runId)
  }

  listWorkerTerminalResources(params: WorkerTerminalListingParams = {}): ListedWorkerTerminal[] {
    return listWorkerTerminalResources(this.orchestration, params)
  }
}
