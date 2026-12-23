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
import { keepForcedFolderWorkspaces } from '../../../../../../shared/sidebar-list/project-window-folder-scope'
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
  pairedDevices: ReadonlyMap<string, string> | undefined
): readonly FolderWorkspace[] {
  const hostVisible = filterFolderWorkspacesForVisibleHosts(
    withoutBotListedFolderWorkspaces(folders, botListed),
    groups,
    visibleHosts,
    defaultHostId
  )
  return pairedDevices
    ? filterFolderWorkspacesFromOtherDevices(hostVisible, pairedDevices)
    : hostVisible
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
  /** Listed despite the host and device filters, tagged Hidden (the active workspace). */
  forcedVisibleIdentities?: readonly string[]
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
  const folderScope = useMemo(() => {
    const candidates = withoutBotListedFolderWorkspaces(
      folderWorkspaces,
      botListedWorktreeIdentities
    )
    const visible = visibleSidebarFolders(
      candidates,
      projectGroups,
      visibleHostIdSet,
      defaultHostId,
      undefined,
      hideWorkspacesFromOtherDevices ? pairedDeviceIdsByEnvironment : undefined
    )
    return keepForcedFolderWorkspaces({
      candidates,
      visible: new Set(visible),
      visibleProjectGroups: filterProjectGroupsForVisibleHosts(
        projectGroups,
        visibleHostIdSet,
        defaultHostId
      ),
      projectGroups,
      defaultHostId,
      forcedVisibleIdentities: args.forcedVisibleIdentities
    })
  }, [
    args.forcedVisibleIdentities,
    botListedWorktreeIdentities,
    defaultHostId,
    folderWorkspaces,
    hideWorkspacesFromOtherDevices,
    pairedDeviceIdsByEnvironment,
    projectGroups,
    visibleHostIdSet
  ])
  const hostFolders = folderScope.visibleFolderWorkspaces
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
        folderScope.visibleProjectGroups,
        { repos: hostRepos, folderWorkspaces: hostFolders },
        { repos: visibleReposForRows, folderWorkspaces: foldersHere }
      ),
    [folderScope.visibleProjectGroups, foldersHere, hostFolders, hostRepos, visibleReposForRows]
  )

  return {
    visibleReposForRows,
    visibleProjectGroupsForRows,
    visibleFolderWorkspacesForRows,
    filterHiddenFolderIdentities: folderScope.filterHiddenIdentities
  }
}
