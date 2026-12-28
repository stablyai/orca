// Computes each `worktree.ps` row's additive `workState` and `completionReason` from live agents,
// orchestration dispatch settlements, and linked bot items.
import { isAgentStatusFresh } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { resolveWorktreeWorkState } from '#shared/worktree/row-display/worktree-work-state'
import type { WorktreeBotItemState } from '../../../bots/items/bot-items-worktree-states-read'
import type { OrchestrationDbConnection } from '../../orchestration/db/orchestration-db'

type DispatchStatus = NonNullable<AgentStatusOrchestrationContext['dispatchStatus']>

export type WorktreeDispatchWorkState = {
  hasUnsettledDispatch: boolean
  latestDispatchStatus: DispatchStatus | null
  dispatchIds: string[]
}

const VALID_DISPATCH_STATUSES = new Set<string>([
  'pending',
  'dispatched',
  'completed',
  'failed',
  'circuit_broken'
])

function parseDispatchStatus(value: unknown): DispatchStatus | null {
  return typeof value === 'string' && VALID_DISPATCH_STATUSES.has(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guarded by VALID_DISPATCH_STATUSES.
      (value as DispatchStatus)
    : null
}

/** Batch-reads orchestration dispatch settlements per worktree ID in a single SQL query. */
export function readWorktreeDispatchStates(
  connection: OrchestrationDbConnection | null,
  worktreeIds: readonly string[]
): Map<string, WorktreeDispatchWorkState> {
  const result = new Map<string, WorktreeDispatchWorkState>()
  if (!connection || worktreeIds.length === 0) {
    return result
  }
  const uniqueIds = [...new Set(worktreeIds)]
  let rows: unknown[]
  try {
    rows = connection.db
      .prepare(
        `SELECT w.worktree_id AS worktree_id, d.id AS dispatch_id, d.status AS status
           FROM json_each(?) AS target
           INNER JOIN worker_dispatches AS w ON w.worktree_id = target.value
           INNER JOIN dispatch_contexts AS d ON d.id = w.dispatch_id
           ORDER BY d.rowid DESC`
      )
      .all(JSON.stringify(uniqueIds))
  } catch {
    return result
  }
  for (const raw of rows) {
    if (
      typeof raw !== 'object' ||
      raw === null ||
      !('worktree_id' in raw) ||
      !('dispatch_id' in raw) ||
      !('status' in raw)
    ) {
      continue
    }
    const worktreeId = typeof raw.worktree_id === 'string' ? raw.worktree_id : null
    const dispatchId = typeof raw.dispatch_id === 'string' ? raw.dispatch_id : null
    const status = parseDispatchStatus(raw.status)
    if (!worktreeId || !dispatchId || !status) {
      continue
    }
    let state = result.get(worktreeId)
    if (!state) {
      state = { hasUnsettledDispatch: false, latestDispatchStatus: status, dispatchIds: [] }
      result.set(worktreeId, state)
    }
    if (status === 'pending' || status === 'dispatched') {
      state.hasUnsettledDispatch = true
    }
    state.dispatchIds.push(dispatchId)
  }
  return result
}

/** Stamps additive `workState` and `completionReason` onto each `worktree.ps` summary row. */
export function applyRuntimeWorktreeWorkStates(args: {
  summaries: Iterable<RuntimeWorktreePsSummary>
  now?: number
  dispatchStatesByWorktreeId?: ReadonlyMap<string, WorktreeDispatchWorkState>
  itemStatesByWorktreeId?: Readonly<Record<string, WorktreeBotItemState>>
}): void {
  const now = args.now ?? Date.now()
  for (const summary of args.summaries) {
    const dispatchState = args.dispatchStatesByWorktreeId?.get(summary.worktreeId)
    const itemState = args.itemStatesByWorktreeId?.[summary.worktreeId]
    const agents = summary.agents.map((row) => ({
      // Stale working/blocked rows cannot pin a finished worktree as active, matching sidebar rules.
      state: row.state !== 'done' && !isAgentStatusFresh(row, now) ? ('done' as const) : row.state,
      dispatchStatus: row.dispatchStatus,
      interrupted: row.interrupted
    }))
    const resolved = resolveWorktreeWorkState({
      worktreeId: summary.worktreeId,
      status: summary.status,
      sidebarStatus: summary.sidebarStatus,
      agents,
      linkedPrState: summary.linkedPR?.state ?? null,
      isMainWorktree: summary.isMainWorktree,
      workspaceKind: summary.workspaceKind,
      botHome: summary.botHome === true,
      hasUnsettledDispatch: dispatchState?.hasUnsettledDispatch === true,
      latestDispatchStatus: dispatchState?.latestDispatchStatus ?? null,
      hasOpenLinkedItem: itemState?.hasOpenItem === true,
      hasDoneLinkedItem: itemState?.hasDoneItem === true
    })
    summary.workState = resolved.workState
    if (resolved.completionReason) {
      summary.completionReason = resolved.completionReason
    } else {
      delete summary.completionReason
    }
  }
}
