import {
  captureWorkspaceNavigation,
  pendingNotifiedNavigation
} from '@/lib/workspace/activation/deferred-workspace-navigation'
import {
  loadedWorktreeActivation,
  withWorktreeActivation
} from '@/lib/workspace/activation/lazy-worktree-activation'
import type { WorkspaceRevealOptions } from '@/lib/workspace/activation/worktree-activation-outcome'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import type { Worktree } from '../../../../shared/worktree/types'

export function pickOwnedWorktree(
  state: AppState,
  excludedId: string | null,
  preferredRepoId?: string | null
): Worktree | undefined {
  const catalog = selectWorktreesByRepo(state)
  const pick = (lists: readonly Worktree[][]) => {
    let best: Worktree | undefined
    let latest = -Infinity
    for (const list of lists) {
      for (const row of list) {
        if (
          row.id === excludedId ||
          row.isArchived ||
          isWorktreeRetiredByRemoval(row) ||
          getDeleteStateForWorktreeHost(row, state.deleteStateByWorktreeId)?.isDeleting ||
          !isWorkspaceOwnedByThisWindow(row.id, row.hostId)
        ) {
          continue
        }
        const visit = getWorktreeVisitTimestamp(state.lastVisitedAtByWorktreeId, row) ?? 0
        if (visit > latest || (visit === latest && best?.isMainWorktree && !row.isMainWorktree)) {
          best = row
          latest = visit
        }
      }
    }
    return best
  }
  const siblings = preferredRepoId && catalog[preferredRepoId]
  return (siblings && pick([siblings])) || pick(Object.values(catalog))
}

// A cold fallback must re-read ownership and let newer commands on the same import commit first.
export function createOwnershipActivation(
  unsubs: (() => void)[],
  reconcile: () => void,
  needsActivation: () => boolean,
  mandatory = false
) {
  let disposed = false
  let waiting = false
  let deferred: Promise<void> | undefined
  unsubs.push(() => {
    disposed = true
  })
  const needed = () => !disposed && needsActivation()
  function deferToNotifiedNavigation(): boolean {
    const navigation = !mandatory && pendingNotifiedNavigation()
    if (!navigation) {
      return false
    }
    if (deferred !== navigation) {
      deferred = navigation
      void navigation.then(() => {
        if (!disposed && deferred === navigation) {
          deferred = undefined
          reconcile()
        }
      })
    }
    return true
  }
  function activate(
    id: string,
    hostId?: ExecutionHostId | null,
    options?: Pick<WorkspaceRevealOptions, 'fromOwnerRouting' | 'providesInitialSurface'>
  ): void {
    if (disposed || waiting) {
      return
    }
    const loaded = loadedWorktreeActivation()
    if (loaded) {
      loaded.activateAndRevealWorkspace(id, {
        executionHostId: hostId ?? undefined,
        revealInSidebar: false,
        ...options
      })
      return
    }
    waiting = true
    const current = captureWorkspaceNavigation()
    withWorktreeActivation(
      () => {
        if (mandatory || current()) {
          reconcile()
        } else {
          queueMicrotask(() => {
            if (needed()) {
              reconcile()
            }
          })
        }
      },
      needed,
      () => {
        waiting = false
      }
    )
  }
  return { activate, deferToNotifiedNavigation, isPending: () => waiting || !!deferred }
}
