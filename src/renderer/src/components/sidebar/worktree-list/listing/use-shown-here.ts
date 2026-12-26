import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-identity'
import { useCurrentWindowProjectScope } from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { createHostScopedRepoOf } from '#shared/sidebar-list/feed/sidebar-feed-index'
import { getVisibleSidebarHostIdSet } from '#shared/sidebar-list/hosts/host-filtering'
import {
  childWorkspaceWindowKeysOf,
  isWorkspaceInProjectWindow
} from '#shared/sidebar-list/project-window-scope'
import { createPoppedOutOwnershipFilter } from '#shared/sidebar-list/windows/popped-out-workspace-filter'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { Worktree } from '#shared/worktree/types'

type ShownHere = {
  hostOf: (worktree: Worktree) => ExecutionHostId
  /** On a host the filter shows, and in this window: not popped out of it, nor outside a project window. */
  isShownHere: (worktree: Worktree) => boolean
}

/** The host and window rules the list's rows follow, for checkouts read straight from the catalog. */
export function useShownHere(): ShownHere {
  const repos = useAppStoreKey('repos')
  const filteredHostIds = useAppStoreKey('visibleWorkspaceHostIds')
  const hostScope = useAppStoreKey('workspaceHostScope')
  const hidePoppedOut = useAppStoreKey('hidePoppedOutWorkspaces') === true && canHidePoppedOut()
  const windowOwnership = useWindowOwnershipIndex()
  const windowScope = useCurrentWindowProjectScope()
  return useMemo((): ShownHere => {
    const repoOf = createHostScopedRepoOf(repos, getIndexedRepoMap(repos))
    const hostOf = (worktree: Worktree): ExecutionHostId =>
      getWorktreeExecutionHostId(worktree, repoOf(worktree))
    if (windowScope) {
      if (windowScope.kind === 'pending' || windowScope.kind === 'tab') {
        return { hostOf, isShownHere: () => true }
      }
      const childWindowKeys = childWorkspaceWindowKeysOf(
        windowScope.snapshot,
        windowScope.windowKey
      )
      return {
        hostOf,
        // A project window ignores the host filter, as its rows do.
        isShownHere: (worktree) =>
          isWorkspaceInProjectWindow(
            workspaceIdentityOf(hostOf(worktree), worktree.id),
            windowScope,
            childWindowKeys
          )
      }
    }
    const visibleHostIds = getVisibleSidebarHostIdSet(filteredHostIds, hostScope)
    const poppedOut = createPoppedOutOwnershipFilter(
      hidePoppedOut,
      hidePoppedOut ? windowOwnership : undefined,
      currentWindowKey()
    )
    return {
      hostOf,
      isShownHere: (worktree) =>
        visibleHostIds?.has(hostOf(worktree)) !== false &&
        !poppedOut.isWorktreeForeignOwned(worktree, hostOf(worktree))
    }
  }, [repos, filteredHostIds, hostScope, hidePoppedOut, windowOwnership, windowScope])
}
