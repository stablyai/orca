// Computes each worktree's additive `workState` and `completionReason` from live agents,
// off-main-thread orchestration dispatch reads, and linked bot items.
import { isAgentStatusFresh } from '#shared/agent-status/contracts/agent-status-freshness'
import { resolveWorktreeExecutionHost } from '#shared/bots/items/bot-item-open-worktrees'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import {
  resolveWorktreeWorkState,
  type WorktreeDurableLifecycleEntry,
  type WorktreeDurableLifecycleSnapshot
} from '#shared/worktree/row-display/worktree-work-state'
import type {
  WorktreeBotItemQueryEntry,
  WorktreeBotItemRegisteredCheckout,
  WorktreeBotItemState
} from '../../../bots/items/bot-items-worktree-states-read'
import type {
  WorktreeDispatchQueryTarget,
  WorktreeDispatchReadResult,
  WorktreeDispatchWorkState
} from '../../orchestration/db/worker-dispatch/worktree-dispatch-work-states-read'
import { runtimeWorktreePsRowKey } from './runtime-worktree-summary-paths'

export type WorktreeLifecycleCandidate = {
  key: string
  worktreeId: string
  hostId?: string | null
  path: string
  instanceId?: string
  createdAt?: number
}

export type WorktreeLifecycleEvidence = {
  dispatchStatesByKey: Map<string, WorktreeDispatchWorkState>
  itemStatesByKey: Record<string, WorktreeBotItemState>
  unavailable: boolean
}

/** Reads durable dispatch and linked bot-item evidence for candidate child worktrees, failing closed on DB errors. */
export async function readWorktreeLifecycleEvidence(args: {
  candidates: readonly WorktreeLifecycleCandidate[]
  /** All registered checkouts across the host catalog so single-row queries agree with full listings on literal-% twins. */
  allRegisteredWorktrees?: readonly WorktreeBotItemRegisteredCheckout[]
  readDispatchStates?:
    | ((
        targets: readonly WorktreeDispatchQueryTarget[]
      ) => Promise<WorktreeDispatchReadResult> | WorktreeDispatchReadResult)
    | null
  existingBotItemsStore?:
    | (() => Promise<{
        worktreeItemStates: (
          worktrees: readonly WorktreeBotItemQueryEntry[],
          allRegisteredWorktrees?: readonly WorktreeBotItemRegisteredCheckout[]
        ) => Promise<Record<string, WorktreeBotItemState>> | Record<string, WorktreeBotItemState>
      } | null>)
    | null
}): Promise<WorktreeLifecycleEvidence> {
  if (args.candidates.length === 0) {
    return { dispatchStatesByKey: new Map(), itemStatesByKey: {}, unavailable: false }
  }
  let dispatchRead: WorktreeDispatchReadResult = { statesByKey: new Map(), unavailable: false }
  if (args.readDispatchStates) {
    try {
      dispatchRead = await args.readDispatchStates(
        args.candidates.map((candidate) => ({
          key: candidate.key,
          worktreeId: candidate.worktreeId,
          hostId: candidate.hostId,
          createdAt: candidate.createdAt
        }))
      )
    } catch {
      dispatchRead = { statesByKey: new Map(), unavailable: true }
    }
  }

  let itemStatesByKey: Record<string, WorktreeBotItemState> = {}
  let itemsUnavailable = false
  if (args.existingBotItemsStore) {
    try {
      const itemsStore = await args.existingBotItemsStore()
      if (itemsStore) {
        itemStatesByKey = await itemsStore.worktreeItemStates(
          args.candidates.map((candidate) => ({
            key: candidate.key,
            id: candidate.worktreeId,
            hostId: candidate.hostId,
            path: candidate.path,
            createdAt: candidate.createdAt,
            dispatchIds: dispatchRead.statesByKey.get(candidate.key)?.dispatchIds
          })),
          args.allRegisteredWorktrees
        )
      }
    } catch {
      itemsUnavailable = true
    }
  }

  return {
    dispatchStatesByKey: dispatchRead.statesByKey,
    itemStatesByKey,
    unavailable: dispatchRead.unavailable || itemsUnavailable
  }
}

/** Projects host-scoped durable lifecycle evidence into a compact snapshot keyed by `composeWorktreeHostIdentity`. */
export function buildWorktreeDurableLifecycleSnapshot(
  candidates: readonly WorktreeLifecycleCandidate[],
  evidence: WorktreeLifecycleEvidence
): WorktreeDurableLifecycleSnapshot {
  if (evidence.unavailable) {
    return { entries: {}, unavailable: true }
  }
  const entries: Record<string, WorktreeDurableLifecycleEntry> = {}
  for (const candidate of candidates) {
    const dispatchState = evidence.dispatchStatesByKey.get(candidate.key)
    const itemState = evidence.itemStatesByKey[candidate.key]
    const identity = composeWorktreeHostIdentity(
      resolveWorktreeExecutionHost(candidate.hostId),
      candidate.worktreeId
    )
    const identityMeta = {
      ...(candidate.instanceId ? { instanceId: candidate.instanceId } : {}),
      ...(candidate.createdAt !== undefined ? { createdAt: candidate.createdAt } : {})
    }
    if (
      itemState?.hasOpenItem === true ||
      dispatchState?.hasUnsettledDispatch === true ||
      dispatchState?.latestDispatchStatus === 'failed' ||
      dispatchState?.latestDispatchStatus === 'circuit_broken'
    ) {
      entries[identity] = { state: 'vetoed', ...identityMeta }
      continue
    }
    if (dispatchState?.latestDispatchStatus === 'completed') {
      entries[identity] = { state: 'completed', completionReason: 'worker_done', ...identityMeta }
      continue
    }
    if (itemState?.hasDoneItem === true) {
      entries[identity] = {
        state: 'completed',
        completionReason: 'linked_item_done',
        ...identityMeta
      }
    }
  }
  return { entries }
}

/** Stamps additive `workState` and `completionReason` onto each `worktree.ps` summary row. */
export function applyRuntimeWorktreeWorkStates(args: {
  summaries: Iterable<RuntimeWorktreePsSummary>
  now?: number
  dispatchStatesByKey?: ReadonlyMap<string, WorktreeDispatchWorkState>
  itemStatesByKey?: Readonly<Record<string, WorktreeBotItemState>>
  evidenceUnavailable?: boolean
}): void {
  const now = args.now ?? Date.now()
  for (const summary of args.summaries) {
    const rowKey = runtimeWorktreePsRowKey(summary)
    const allowBareFallback =
      summary.hostId === undefined || summary.hostId === LOCAL_EXECUTION_HOST_ID
    const dispatchState =
      args.dispatchStatesByKey?.get(rowKey) ??
      (allowBareFallback ? args.dispatchStatesByKey?.get(summary.worktreeId) : undefined)
    const itemState =
      args.itemStatesByKey?.[rowKey] ??
      (allowBareFallback ? args.itemStatesByKey?.[summary.worktreeId] : undefined)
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
      hasDoneLinkedItem: itemState?.hasDoneItem === true,
      evidenceUnavailable: args.evidenceUnavailable === true
    })
    summary.workState = resolved.workState
    if (resolved.completionReason) {
      summary.completionReason = resolved.completionReason
    } else {
      delete summary.completionReason
    }
  }
}
