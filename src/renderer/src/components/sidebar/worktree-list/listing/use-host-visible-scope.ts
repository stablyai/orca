import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  selectPendingWorktreeCreationKeys,
  toPendingCreationRefs
} from './pending-worktree-creation-keys'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  withoutRelayedWslCopies,
  type RelayedWslCopies
} from '../../../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { SidebarWorktreeFilters } from './use-filters'
import { windowProjectContentsReader } from './window-project-contents'
import { filterFolderWorkspacesFromOtherDevices } from '../../../../../../shared/workspace-view/workspace-creator-visibility'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import {
  withoutPoppedOutFolderWorkspaces,
  withoutPoppedOutProjectGroups,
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
  filterReposForVisibleHosts,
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
  repoMap: ReadonlyMap<string, Repo>
  worktrees: readonly Worktree[]
  projectGroups: readonly ProjectGroup[]
  folderWorkspaces: readonly FolderWorkspace[]
  pairedDeviceIdsByEnvironment: Parameters<typeof filterFolderWorkspacesFromOtherDevices>[1]
  /** Listed under their bot instead (compute-visible-worktrees.ts). */
  botListedWorktreeIdentities?: ReadonlySet<string>
  relayedWslCopies?: RelayedWslCopies
}) {
  const {
    filterState,
    defaultHostId,
    repos,
    repoMap,
    worktrees,
    projectGroups,
    folderWorkspaces,
    pairedDeviceIdsByEnvironment,
    botListedWorktreeIdentities,
    relayedWslCopies
  } = args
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
  const pendingCreationKeys = useAppStoreKey(
    'pendingWorktreeCreations',
    useShallow((creations) => selectPendingWorktreeCreationKeys(creations))
  )
  const hiddenProjects = useMemo(
    () => indexHiddenProjects(repos, defaultHostId),
    [defaultHostId, repos]
  )
  const hostRepos = useMemo(
    () => filterReposForVisibleHosts(repos, visibleHostIdSet, defaultHostId),
    [defaultHostId, repos, visibleHostIdSet]
  )
  const visibleReposForRows = useMemo(
    () =>
      withoutPoppedOutRepos(
        hostRepos,
        windowProjectContentsReader(
          worktrees,
          botListedWorktreeIdentities,
          repoMap,
          defaultHostId,
          toPendingCreationRefs(pendingCreationKeys)
        ),
        hidePoppedOutWorkspaces,
        ownershipIndex,
        defaultHostId,
        thisWindowKey
      ),
    [
      botListedWorktreeIdentities,
      defaultHostId,
      hidePoppedOutWorkspaces,
      hostRepos,
      ownershipIndex,
      pendingCreationKeys,
      repoMap,
      thisWindowKey,
      worktrees
    ]
  )
  const hostFolders = useMemo(
    () =>
      visibleSidebarFolders(
        folderWorkspaces,
        projectGroups,
        visibleHostIdSet,
        defaultHostId,
        botListedWorktreeIdentities,
        hideWorkspacesFromOtherDevices ? pairedDeviceIdsByEnvironment : undefined,
        { filterRepoIds: filterState.filterRepoIds, repos, hiddenProjects }
      ),
    [
      botListedWorktreeIdentities,
      defaultHostId,
      filterState.filterRepoIds,
      folderWorkspaces,
      hiddenProjects,
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      projectGroups,
      repos,
      visibleHostIdSet
    ]
  )
  const foldersHere = useMemo(
    () =>
      withoutPoppedOutFolderWorkspaces(
        hostFolders,
        hidePoppedOutWorkspaces,
        ownershipIndex,
        thisWindowKey
      ),
    [hidePoppedOutWorkspaces, hostFolders, ownershipIndex, thisWindowKey]
  )
  const visibleFolderWorkspacesForRows = useMemo(
    () => withoutRelayedWslCopies(foldersHere, getFolderWorkspaceHostIdentity, relayedWslCopies),
    [foldersHere, relayedWslCopies]
  )
  const visibleProjectGroupsForRows = useMemo(
    () =>
      withoutPoppedOutProjectGroups(
        filterProjectGroupsForVisibleHosts(projectGroups, visibleHostIdSet, defaultHostId),
        { repos: hostRepos, folderWorkspaces: hostFolders },
        { repos: visibleReposForRows, folderWorkspaces: foldersHere }
      ),
    [
      defaultHostId,
      foldersHere,
      hostFolders,
      hostRepos,
      projectGroups,
      visibleHostIdSet,
      visibleReposForRows
    ]
  )

  return { visibleReposForRows, visibleProjectGroupsForRows, visibleFolderWorkspacesForRows }
}
