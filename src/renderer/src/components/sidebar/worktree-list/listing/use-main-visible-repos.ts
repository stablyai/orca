import { useMemo } from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { feedPendingCreations } from '../../../../../../shared/sidebar-list/feed/feed-pending-creations'
import type { SidebarFeedDomains } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-domains'
import {
  feedWorktreeHostId,
  type SidebarFeedIndex
} from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import {
  filterReposForVisibleHosts,
  getVisibleSidebarHostIdSet
} from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import { withoutBotListedWorktrees } from '../../../../../../shared/sidebar-list/selection/visible-worktrees'
import { withoutPoppedOutRepos } from '../../../../../../shared/sidebar-list/windows/popped-out-workspace-filter'
import type { WindowOwnershipLookup } from '../../../../../../shared/window-ownership/window-ownership-lookup'
import type { SidebarWorktreeFilters } from './use-filters'
import { useReusedArrayIdentity } from './use-reused-array-identity'

/** The projects planSidebarFeedRows will show; their external worktree cards are read before it. */
export function useMainVisibleRepos(args: {
  repos: readonly Repo[]
  filterState: SidebarWorktreeFilters['filterState']
  defaultHostId: ExecutionHostId
  hiddenHostIds?: ReadonlySet<ExecutionHostId>
  index: SidebarFeedIndex
  domains: SidebarFeedDomains
  botListedWorktreeIdentities: ReadonlySet<string>
  hidePoppedOutWorkspaces: boolean
  ownershipIndex: WindowOwnershipLookup
  thisWindowKey: string
}): readonly Repo[] {
  const {
    repos,
    defaultHostId,
    hiddenHostIds,
    index,
    domains,
    botListedWorktreeIdentities,
    hidePoppedOutWorkspaces,
    ownershipIndex,
    thisWindowKey
  } = args
  const { visibleWorkspaceHostIds, workspaceHostScope } = args.filterState
  const hostRepos = useMemo(
    () =>
      filterReposForVisibleHosts(
        repos,
        getVisibleSidebarHostIdSet(visibleWorkspaceHostIds, workspaceHostScope),
        defaultHostId,
        hiddenHostIds
      ),
    [repos, visibleWorkspaceHostIds, workspaceHostScope, defaultHostId, hiddenHostIds]
  )
  return useReusedArrayIdentity(
    useMemo(
      () => [
        ...withoutPoppedOutRepos(
          hostRepos,
          () => ({
            worktrees: withoutBotListedWorktrees(index.worktrees, botListedWorktreeIdentities),
            worktreeHostIdOf: (worktree) =>
              feedWorktreeHostId(index, worktree, defaultHostId) ?? defaultHostId,
            creations: feedPendingCreations(domains, index, undefined, hiddenHostIds, defaultHostId)
          }),
          hidePoppedOutWorkspaces,
          ownershipIndex,
          defaultHostId,
          thisWindowKey
        )
      ],
      [
        hostRepos,
        hidePoppedOutWorkspaces,
        index,
        domains,
        botListedWorktreeIdentities,
        ownershipIndex,
        defaultHostId,
        hiddenHostIds,
        thisWindowKey
      ]
    )
  )
}
