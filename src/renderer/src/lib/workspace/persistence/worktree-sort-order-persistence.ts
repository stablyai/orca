import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorktreeRuntimeOwnerState } from '../ownership/worktree-runtime-owner-state'
import {
  splitWorktreeSortOrderByHost,
  type WorktreeSortOrderHostGroup
} from './worktree-sort-order-host-split'

export type PersistedSortOrderEntry = Pick<WorktreeSortOrderHostGroup, 'orderedIds' | 'rowHostIds'>
export type PersistedSortOrderByHost = Map<string, PersistedSortOrderEntry>

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

function ignoreSortOrderPersistenceFailure(
  promise: Promise<unknown>,
  onFailure?: () => void
): void {
  void promise.catch(() => {
    onFailure?.()
    // Best-effort sort persistence must not turn SSH disconnects into unhandled crash diagnostics.
  })
}

export function persistWorktreeSortOrderByHost(
  state: WorktreeRuntimeOwnerState,
  orderedIds: readonly string[],
  lastPersistedByHost?: PersistedSortOrderByHost
): void {
  const groups = splitWorktreeSortOrderByHost(state, orderedIds)
  if (lastPersistedByHost) {
    // Why: a host that left the list must not keep its ids cached for the list's lifetime.
    const liveHostIds = new Set(groups.map((group) => group.hostId))
    for (const hostId of lastPersistedByHost.keys()) {
      if (!liveHostIds.has(hostId)) {
        lastPersistedByHost.delete(hostId)
      }
    }
  }
  for (const group of groups) {
    const previous = lastPersistedByHost?.get(group.hostId)
    if (
      previous &&
      sameStringList(previous.orderedIds, group.orderedIds) &&
      sameStringList(previous.rowHostIds, group.rowHostIds)
    ) {
      continue
    }
    const nextEntry: PersistedSortOrderEntry = {
      orderedIds: group.orderedIds,
      rowHostIds: group.rowHostIds
    }
    lastPersistedByHost?.set(group.hostId, nextEntry)
    const clearFailed = lastPersistedByHost
      ? () => {
          if (lastPersistedByHost.get(group.hostId) === nextEntry) {
            lastPersistedByHost.delete(group.hostId)
          }
        }
      : undefined
    const parsed = parseExecutionHostId(group.hostId)
    if (parsed?.kind === 'runtime') {
      ignoreSortOrderPersistenceFailure(
        callRuntimeRpc(
          { kind: 'environment', environmentId: parsed.environmentId },
          'worktree.persistSortOrder',
          { orderedIds: group.orderedIds, hostIds: group.rowHostIds },
          { timeoutMs: 15_000 }
        ),
        clearFailed
      )
      continue
    }

    ignoreSortOrderPersistenceFailure(
      window.api.worktrees.persistSortOrder({
        orderedIds: group.orderedIds,
        hostIds: group.rowHostIds
      }),
      clearFailed
    )
  }
}
