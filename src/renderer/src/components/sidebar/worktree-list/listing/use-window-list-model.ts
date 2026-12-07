import { useMemo } from 'react'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import {
  filterCollapsedGroupsForProjectWindow,
  filterReposForProjectWindow,
  filterRowsForProjectWindow,
  scopeWorktreesForProjectWindow
} from '../../../../../../shared/sidebar-list/project-window-scope'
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
            workspaceHostScope: 'all',
            hidePoppedOutWorkspaces: false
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
  const repoOf = useMemo(() => createHostScopedRepoOf(repos, repoMap), [repos, repoMap])
  const visibleWorktrees = useMemo(
    () =>
      scopeWorktreesForProjectWindow({
        scope: projectWindowScope,
        allWorktrees: rawVisibleWorktrees,
        repoOf,
        defaultHostId,
        worktreeLineageById: args.worktreeLineageById
      }).scopedWorktrees,
    [projectWindowScope, rawVisibleWorktrees, repoOf, defaultHostId, args.worktreeLineageById]
  )
  const scopedRepos = useMemo(
    () => (projectWindowScope ? filterReposForProjectWindow(repos, projectWindowScope) : repos),
    [projectWindowScope, repos]
  )
  const scopedFolderWorkspaces = useMemo(() => {
    if (!projectWindowScope) {
      return folderWorkspaces
    }
    if (projectWindowScope.kind === 'workspace' || projectWindowScope.kind === 'tab') {
      const keys = projectWindowScope.workspaceKeys ?? [projectWindowScope.workspaceKey]
      const folderIds = new Set<string>()
      for (const key of keys) {
        if (key.startsWith('folder:')) {
          folderIds.add(key.slice('folder:'.length))
        }
      }
      return folderIds.size > 0
        ? folderWorkspaces.filter((item) => folderIds.has(item.id))
        : EMPTY_FOLDER_WORKSPACES
    }
    return EMPTY_FOLDER_WORKSPACES
  }, [folderWorkspaces, projectWindowScope])
  const visibleScope = useSidebarHostVisibleScope({
    filterState: effectiveFilterState,
    defaultHostId,
    repos: scopedRepos,
    projectGroups: projectWindowScope ? EMPTY_PROJECT_GROUPS : args.projectGroups,
    folderWorkspaces: scopedFolderWorkspaces,
    pairedDeviceIdsByEnvironment,
    botListedWorktreeIdentities
  })
  const isSingleWorkspaceScope =
    projectWindowScope?.kind === 'workspace' || projectWindowScope?.kind === 'tab'
  const externalWorktreeCards = useSidebarExternalWorktreeCards({
    repos,
    visibleReposForRows: isSingleWorkspaceScope ? [] : visibleScope.visibleReposForRows,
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
    visibleReposForRows: visibleScope.visibleReposForRows,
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
