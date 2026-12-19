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
  indexHiddenProjects,
  type HiddenProjects
} from '../../../../../../shared/project/catalog/hidden-projects'
import {
  filterFolderWorkspacesForSelectedRepos,
  type FolderProjectFilterRepo
} from '../../../../../../shared/sidebar-list/folders/folder-workspace-project-filter'
import {
  filterFolderWorkspacesForVisibleHosts,
  filterProjectGroupsForVisibleHosts,
  getVisibleSidebarHostIdSet
} from '../../../../../../shared/sidebar-list/hosts/host-filtering'

export function visibleSidebarFolders(
  folders: readonly FolderWorkspace[],
  groups: readonly ProjectGroup[],
  visibleHosts: ReadonlySet<ExecutionHostId> | null,
  defaultHostId: ExecutionHostId,
  botListed: ReadonlySet<string> | undefined,
  pairedDevices: ReadonlyMap<string, string> | undefined,
  projectFilter?: {
    readonly filterRepoIds: readonly string[]
    readonly repos: readonly FolderProjectFilterRepo[]
    readonly hiddenProjects?: HiddenProjects
  }
): readonly FolderWorkspace[] {
  const hostVisible = filterFolderWorkspacesForVisibleHosts(
    withoutBotListedFolderWorkspaces(folders, botListed),
    groups,
    visibleHosts,
    defaultHostId
  )
  const deviceVisible = pairedDevices
    ? filterFolderWorkspacesFromOtherDevices(hostVisible, pairedDevices)
    : hostVisible
  return projectFilter
    ? filterFolderWorkspacesForSelectedRepos(deviceVisible, {
        filterRepoIds: projectFilter.filterRepoIds,
        repos: projectFilter.repos,
        projectGroups: groups,
        hiddenProjects: projectFilter.hiddenProjects
      })
    : deviceVisible
}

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
    hidePoppedOutWorkspaces: rawHidePoppedOutWorkspaces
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
      hostVisibleRepos,
      hidePoppedOutWorkspaces,
      ownershipIndex,
      defaultHostId,
      thisWindowKey
    )
  }, [
    defaultHostId,
    hidePoppedOutWorkspaces,
    ownershipIndex,
    repos,
    thisWindowKey,
    visibleHostIdSet
  ])
  const visibleProjectGroupsForRows = useMemo(
    () => filterProjectGroupsForVisibleHosts(projectGroups, visibleHostIdSet, defaultHostId),
    [defaultHostId, projectGroups, visibleHostIdSet]
  )
  const hiddenProjects = useMemo(
    () => indexHiddenProjects(repos, defaultHostId),
    [defaultHostId, repos]
  )
  const visibleFolderWorkspacesForRows = useMemo(() => {
    return withoutPoppedOutFolderWorkspaces(
      visibleSidebarFolders(
        folderWorkspaces,
        projectGroups,
        visibleHostIdSet,
        defaultHostId,
        args.botListedWorktreeIdentities,
        hideWorkspacesFromOtherDevices ? args.pairedDeviceIdsByEnvironment : undefined,
        { filterRepoIds: filterState.filterRepoIds, repos, hiddenProjects }
      ),
      hidePoppedOutWorkspaces,
      ownershipIndex,
      thisWindowKey
    )
  }, [
    args.botListedWorktreeIdentities,
    args.pairedDeviceIdsByEnvironment,
    defaultHostId,
    filterState.filterRepoIds,
    folderWorkspaces,
    hiddenProjects,
    hidePoppedOutWorkspaces,
    hideWorkspacesFromOtherDevices,
    ownershipIndex,
    projectGroups,
    repos,
    thisWindowKey,
    visibleHostIdSet
  ])

  return { visibleReposForRows, visibleProjectGroupsForRows, visibleFolderWorkspacesForRows }
}
