import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectVisibleSidebarFolderWorkspaces } from '../../../../../../shared/sidebar-list/hosts/visible-folder-workspaces'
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
import type { WorkspaceStatusDefinition } from '../../../../../../shared/worktree/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { SidebarWorktreeFilters } from './use-filters'
import { windowProjectContentsReader } from './window-project-contents'
import type { filterFolderWorkspacesFromOtherDevices } from '../../../../../../shared/workspace-view/workspace-creator-visibility'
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
import {
  filterProjectGroupsForVisibleHosts,
  filterReposForVisibleHosts,
  getVisibleSidebarHostIdSet
} from '../../../../../../shared/sidebar-list/hosts/host-filtering'

const NO_PAIRED_DEVICES: ReadonlyMap<string, string> = new Map()

/** Folder rows the sidebar shows; pairedDevices only when hiding other devices, statuses only when hiding by status. */
export function visibleSidebarFolders(
  folders: readonly FolderWorkspace[],
  groups: readonly ProjectGroup[],
  visibleHosts: ReadonlySet<ExecutionHostId> | null,
  defaultHostId: ExecutionHostId,
  botListed: ReadonlySet<string> | undefined,
  pairedDevices: ReadonlyMap<string, string> | undefined,
  status?: {
    hideWorkspacesByStatus?: boolean
    hiddenWorkspaceStatusIds?: readonly string[]
    workspaceStatuses: readonly WorkspaceStatusDefinition[]
  }
): readonly FolderWorkspace[] {
  return selectVisibleSidebarFolderWorkspaces({
    folderWorkspaces: folders,
    botListedWorktreeIdentities: botListed,
    projectGroups: groups,
    visibleHostIdSet: visibleHosts,
    defaultHostId,
    filters: {
      hideWorkspacesFromOtherDevices: pairedDevices !== undefined,
      hideWorkspacesByStatus: status?.hideWorkspacesByStatus === true,
      hiddenWorkspaceStatusIds: status?.hiddenWorkspaceStatusIds ?? []
    },
    pairedDeviceIdsByEnvironment: pairedDevices ?? NO_PAIRED_DEVICES,
    workspaceStatuses: status?.workspaceStatuses ?? []
  })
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
    hideWorkspacesByStatus,
    hiddenWorkspaceStatusIds,
    hidePoppedOutWorkspaces: rawHidePoppedOutWorkspaces
  } = filterState
  const workspaceStatuses = useAppStoreKey('workspaceStatuses')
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
        { hideWorkspacesByStatus, hiddenWorkspaceStatusIds, workspaceStatuses }
      ),
    [
      botListedWorktreeIdentities,
      defaultHostId,
      folderWorkspaces,
      hiddenWorkspaceStatusIds,
      hideWorkspacesByStatus,
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      projectGroups,
      visibleHostIdSet,
      workspaceStatuses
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
