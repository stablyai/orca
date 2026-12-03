import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import {
  isProjectWindow,
  isWorkspaceOwnedByThisWindow,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'

function pickOwnedProjectWorkspace(
  state: AppState,
  excludedId: string | null
): { readonly id: string; readonly hostId: ExecutionHostId | null } | null {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const lastVisited = state.lastVisitedAtByWorktreeId
  const candidates: Worktree[] = []
  for (const list of Object.values(worktreesByRepo)) {
    for (const worktree of list) {
      if (
        worktree.id === excludedId ||
        worktree.isArchived ||
        isWorktreeRetiredByRemoval(worktree) ||
        getDeleteStateForWorktreeHost(worktree, state.deleteStateByWorktreeId)?.isDeleting ||
        !isWorkspaceOwnedByThisWindow(worktree.id, worktree.hostId)
      ) {
        continue
      }
      candidates.push(worktree)
    }
  }
  if (candidates.length === 0) {
    return null
  }
  candidates.sort((a, b) => {
    const timeDiff =
      (getWorktreeVisitTimestamp(lastVisited, b) ?? 0) -
      (getWorktreeVisitTimestamp(lastVisited, a) ?? 0)
    if (timeDiff !== 0) {
      return timeDiff
    }
    return Number(Boolean(a.isMainWorktree)) - Number(Boolean(b.isMainWorktree))
  })
  const best = candidates[0]
  return best ? { id: best.id, hostId: best.hostId ?? null } : null
}

/**
 * Keep a project window pointed at a workspace it owns on boot or when the active workspace moves out / is deleted.
 */
export function installProjectWindowSelectionSync(unsubs: (() => void)[]): void {
  if (!isProjectWindow()) {
    return
  }
  let syncing = false
  const reconcile = (): void => {
    if (syncing) {
      return
    }
    const state = useAppStore.getState()
    if (!state.workspaceSessionReady) {
      return
    }
    syncing = true
    try {
      const activeId = state.activeWorktreeId
      const activeOwned =
        activeId !== null &&
        isWorkspaceOwnedByThisWindow(activeId, state.activeWorkspaceExecutionHostId)
      if (activeOwned) {
        return
      }
      const successor = pickOwnedProjectWorkspace(state, activeId)
      if (successor) {
        activateAndRevealWorkspace(successor.id, {
          ...(successor.hostId ? { executionHostId: successor.hostId } : {}),
          revealInSidebar: false
        })
      } else if (activeId !== null) {
        state.setActiveWorktree(null)
      }
    } finally {
      syncing = false
    }
  }

  const unsubSnapshot = subscribeWindowOwnershipSnapshot(reconcile)
  const unsubStore = useAppStore.subscribe((next, prev) => {
    if (
      next.workspaceSessionReady &&
      (!prev.workspaceSessionReady ||
        next.activeWorktreeId !== prev.activeWorktreeId ||
        selectWorktreesByRepo(next) !== selectWorktreesByRepo(prev))
    ) {
      reconcile()
    }
  })

  reconcile()
  unsubs.push(unsubSnapshot, unsubStore)
}
