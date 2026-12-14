import { useMemo } from 'react'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { SidebarWorktreeFilters } from './use-filters'
import { filterFolderWorkspacesFromOtherDevices } from '../../../../../../shared/workspace-view/workspace-creator-visibility'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import {
  withoutPoppedOutFolderWorkspaces,
  withoutPoppedOutRepos
} from '../../../../../../shared/sidebar-list/windows/popped-out-workspace-filter'
import { withoutBotListedFolderWorkspaces } from '../../../../../../shared/sidebar-list/selection/visible-worktrees'
import {
  filterFolderWorkspacesForVisibleHosts,
  filterProjectGroupsForVisibleHosts,
  getVisibleSidebarHostIdSet
} from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import {
  filterFolderWorkspacesForGroupFilter,
  filterProjectGroupsForGroupFilter,
  filterReposForGroupFilter
} from '../../../../../../shared/workspace-view/project-group-filter'

// Apply host/device scope consistently to repos, project groups and folder workspaces.
export function useSidebarHostVisibleScope(args: {
  filterState: SidebarWorktreeFilters['filterState']
  defaultHostId: ExecutionHostId
  repos: readonly Repo[]
  projectGroups: readonly ProjectGroup[]
  folderWorkspaces: readonly FolderWorkspace[]
  pairedDeviceIdsByEnvironment: Parameters<typeof filterFolderWorkspacesFromOtherDevices>[1]
  /** Listed under their bot instead (compute-visible-worktrees.ts). */
  botListedWorktreeIdentities?: ReadonlySet<string>
}) {
  const { filterState, defaultHostId, repos, projectGroups, folderWorkspaces } = args
  const {
    visibleWorkspaceHostIds,
    workspaceHostScope,
    hideWorkspacesFromOtherDevices,
    hidePoppedOutWorkspaces: rawHidePoppedOutWorkspaces,
    filterProjectGroupIds = []
  } = filterState
  const hidePoppedOutWorkspaces = rawHidePoppedOutWorkspaces === true && canHidePoppedOut()
  const ownershipIndex = useWindowOwnershipIndex()
  const thisWindowKey = currentWindowKey()
  const visibleHostIdSet = useMemo(
    () => getVisibleSidebarHostIdSet(visibleWorkspaceHostIds, workspaceHostScope),
    [visibleWorkspaceHostIds, workspaceHostScope]
  )
  const visibleReposForRows = useMemo(() => {
    const hostVisibleRepos = !visibleHostIdSet
      ? repos
      : repos.filter((repo) => {
          const hostId =
            repo.connectionId || repo.executionHostId ? getRepoExecutionHostId(repo) : defaultHostId
          return visibleHostIdSet.has(hostId)
        })
    return withoutPoppedOutRepos(
      filterReposForGroupFilter(hostVisibleRepos, filterProjectGroupIds),
      hidePoppedOutWorkspaces,
      ownershipIndex,
      defaultHostId,
      thisWindowKey
    )
  }, [
    defaultHostId,
    filterProjectGroupIds,
    hidePoppedOutWorkspaces,
    ownershipIndex,
    repos,
    thisWindowKey,
    visibleHostIdSet
  ])
  const visibleProjectGroupsForRows = useMemo(
    () =>
      filterProjectGroupsForGroupFilter(
        filterProjectGroupsForVisibleHosts(projectGroups, visibleHostIdSet, defaultHostId),
        filterProjectGroupIds
      ),
    [defaultHostId, filterProjectGroupIds, projectGroups, visibleHostIdSet]
  )
  const visibleFolderWorkspacesForRows = useMemo(() => {
    const hostVisibleWorkspaces = filterFolderWorkspacesForVisibleHosts(
      withoutBotListedFolderWorkspaces(folderWorkspaces, args.botListedWorktreeIdentities),
      projectGroups,
      visibleHostIdSet,
      defaultHostId
    )
    const deviceVisibleWorkspaces = hideWorkspacesFromOtherDevices
      ? filterFolderWorkspacesFromOtherDevices(
          hostVisibleWorkspaces,
          args.pairedDeviceIdsByEnvironment
        )
      : hostVisibleWorkspaces
    return withoutPoppedOutFolderWorkspaces(
      filterFolderWorkspacesForGroupFilter(deviceVisibleWorkspaces, filterProjectGroupIds),
      hidePoppedOutWorkspaces,
      ownershipIndex,
      thisWindowKey
    )
  }, [
    args.botListedWorktreeIdentities,
    args.pairedDeviceIdsByEnvironment,
    defaultHostId,
    filterProjectGroupIds,
    folderWorkspaces,
    hidePoppedOutWorkspaces,
    hideWorkspacesFromOtherDevices,
    ownershipIndex,
    projectGroups,
    thisWindowKey,
    visibleHostIdSet
  ])

  return { visibleReposForRows, visibleProjectGroupsForRows, visibleFolderWorkspacesForRows }
}
