import { useMemo } from 'react'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import {
  filterCollapsedGroupsForProjectWindow,
  filterRowsForProjectWindow,
  resolveProjectWindowMemberIdentities
} from '../../../../../../shared/sidebar-list/project-window-scope'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { SidebarListModel, SidebarListModelArgs } from './sidebar-list-model'
import { useSidebarExternalWorktreeCards } from './use-external-worktree-cards'
import { useSidebarHostVisibleScope } from './use-host-visible-scope'
import { useSidebarSectionRows } from './use-section-rows'
import { useSidebarWorktreeSortOrder } from './use-sort-order'
import { useOrderHeldWhileEngaged } from './use-order-hold'
import { useVisibleSidebarWorktrees } from './use-visible-worktrees'

const EMPTY_PROJECT_GROUPS: SidebarListModelArgs['projectGroups'] = []
const EMPTY_FOLDER_WORKSPACES: SidebarListModelArgs['folderWorkspaces'] = []

export function useWindowSidebarListModel(args: SidebarListModelArgs): SidebarListModel {
  const {
    filterState,
    sortBy,
    repoMap,
    repos,
    defaultHostId,
    folderWorkspaces,
    projectWindowScope
  } = args
  const effectiveFilterState = useMemo<SidebarListModelArgs['filterState']>(
    () =>
      projectWindowScope
        ? {
            ...filterState,
            filterRepoIds: [],
            visibleWorkspaceHostIds: null,
            workspaceHostScope: 'all'
          }
        : filterState,
    [filterState, projectWindowScope]
  )
  const sortedIds = useOrderHeldWhileEngaged(
    useSidebarWorktreeSortOrder({ repoMap, sortBy }),
    sortBy
  )
  const {
    visibleWorktrees: rawVisibleWorktrees,
    pairedDeviceIdsByEnvironment,
    botListedWorktreeIdentities
  } = useVisibleSidebarWorktrees({
    filterState: effectiveFilterState,
    sortBy,
    sortedIds,
    repoMap,
    worktreeLineageById: args.worktreeLineageById,
    defaultHostId,
    agentSendTargetWorktreeId: args.agentSendTargetWorktreeId
  })
  const projectMemberIdentities = useMemo(() => {
    if (!projectWindowScope) {
      return null
    }
    return resolveProjectWindowMemberIdentities({
      scope: projectWindowScope,
      worktrees: args.allWorktrees,
      folderWorkspaces,
      lineageById: args.worktreeLineageById,
      repoOf: createHostScopedRepoOf(repos, repoMap),
      defaultHostId
    })
  }, [
    projectWindowScope,
    args.allWorktrees,
    folderWorkspaces,
    args.worktreeLineageById,
    repos,
    repoMap,
    defaultHostId
  ])
  const visibleWorktrees = useMemo(
    () =>
      projectMemberIdentities
        ? rawVisibleWorktrees.filter((worktree) =>
            projectMemberIdentities.has(getWorktreeHostIdentity(worktree))
          )
        : rawVisibleWorktrees,
    [projectMemberIdentities, rawVisibleWorktrees]
  )
  const visibleScope = useSidebarHostVisibleScope({
    filterState: effectiveFilterState,
    defaultHostId,
    repos: projectWindowScope
      ? projectWindowScope.kind === 'project'
        ? repos.filter(
            (repo) =>
              repo.id === projectWindowScope.repoId &&
              getRepoExecutionHostId(repo) === projectWindowScope.hostId
          )
        : []
      : repos,
    projectGroups: projectWindowScope ? EMPTY_PROJECT_GROUPS : args.projectGroups,
    folderWorkspaces: projectWindowScope ? EMPTY_FOLDER_WORKSPACES : folderWorkspaces,
    pairedDeviceIdsByEnvironment,
    botListedWorktreeIdentities
  })
  const externalWorktreeCards = useSidebarExternalWorktreeCards({
    repos,
    visibleReposForRows: visibleScope.visibleReposForRows,
    detectedWorktreesByRepo: args.detectedWorktreesByRepo,
    filterRepoIds: effectiveFilterState.filterRepoIds
  })
  const effectiveCollapsedGroups = useMemo(
    () =>
      projectWindowScope
        ? filterCollapsedGroupsForProjectWindow(args.collapsedGroups)
        : args.collapsedGroups,
    [args.collapsedGroups, projectWindowScope]
  )
  const rawRowModel = useSidebarSectionRows({
    groupBy: args.groupBy,
    sortBy: args.sortBy,
    projectOrderBy: args.projectOrderBy,
    pinnedDisplayPolicy: args.pinnedDisplayPolicy,
    defaultHostId,
    worktrees: visibleWorktrees,
    repos,
    repoMap,
    worktreeMap: args.worktreeMap,
    worktreeLineageById: args.worktreeLineageById,
    prCache: args.prCache,
    settings: args.settings,
    workspaceStatuses: args.workspaceStatuses,
    effectiveCollapsedGroups,
    agentSendTargetWorktreeId: args.agentSendTargetWorktreeId,
    projectGrouping: args.projectGrouping,
    visibleReposForRows: projectWindowScope ? [] : visibleScope.visibleReposForRows,
    visibleProjectGroupsForRows: visibleScope.visibleProjectGroupsForRows,
    visibleFolderWorkspacesForRows: visibleScope.visibleFolderWorkspacesForRows,
    importedWorktreesByRepo: externalWorktreeCards.importedWorktreesByRepo,
    newExternalWorktreesInboxByRepo: externalWorktreeCards.newExternalWorktreesInboxByRepo,
    filterRepoIds: effectiveFilterState.filterRepoIds,
    visibleWorkspaceHostIds: effectiveFilterState.visibleWorkspaceHostIds,
    workspaceHostScope: effectiveFilterState.workspaceHostScope
  })
  const rowModel = useMemo(
    () =>
      projectWindowScope
        ? {
            ...rawRowModel,
            rows: filterRowsForProjectWindow(rawRowModel.rows, projectWindowScope),
            sectionRows: filterRowsForProjectWindow(rawRowModel.sectionRows, projectWindowScope)
          }
        : rawRowModel,
    [projectWindowScope, rawRowModel]
  )
  return { visibleWorktrees, visibleScope, externalWorktreeCards, rowModel }
}
