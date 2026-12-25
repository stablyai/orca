import { useMemo } from 'react'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import {
  filterCollapsedGroupsForProjectWindow,
  filterReposForProjectWindow,
  filterRowsForProjectWindow,
  scopeFolderWorkspacesForProjectWindow,
  scopeWorktreesForProjectWindow,
  shouldSkipBotHiddenFilter
} from '../../../../../../shared/sidebar-list/project-window-scope'
import type { SidebarListModel, SidebarListModelArgs } from './sidebar-list-model'
import { useSidebarExternalWorktreeCards } from './use-external-worktree-cards'
import { withoutArchivedSidebarRows } from '../../../../../../shared/sidebar-list/selection/sidebar-archive'
import { useHiddenSidebarArchive } from './use-hidden-sidebar-archive'
import { useSidebarHostVisibleScope } from './use-host-visible-scope'
import { useSidebarSectionRows } from './use-section-rows'
import { useFolderWorkspaceOrder } from './use-folder-workspace-order'
import { useSidebarWorktreeSortOrder } from './use-sort-order'
import { useOrderHeldWhileEngaged, useProjectRecencyHeldWhileEngaged } from './use-order-hold'
import { getWindowSidebarFilters } from '../controls/sidebar-filter-actions'
import { useVisibleSidebarWorktrees } from './use-visible-worktrees'
import { indexWorktreesByIdentity, overlayWindowSectionRows } from './window-record-overlay'

export function useWindowSidebarListModel(args: SidebarListModelArgs): SidebarListModel {
  const {
    filterState,
    sortBy,
    repoMap,
    repos,
    defaultHostId,
    folderWorkspaces: unsortedFolderWorkspaces,
    projectWindowScope
  } = args
  const folderWorkspaces = useFolderWorkspaceOrder(unsortedFolderWorkspaces, sortBy)
  const isTabScope = projectWindowScope?.kind === 'tab'
  const hiddenArchive = useHiddenSidebarArchive(projectWindowScope)
  const forcedVisibleWorktreeIds = useMemo(
    () => (args.agentSendTargetWorktreeId ? [args.agentSendTargetWorktreeId] : undefined),
    [args.agentSendTargetWorktreeId]
  )
  const skipBotHiddenFilter = shouldSkipBotHiddenFilter(projectWindowScope)
  const effectiveFilterState = useMemo(
    () => getWindowSidebarFilters(filterState, projectWindowScope),
    [filterState, projectWindowScope]
  )
  const sortOrder = useSidebarWorktreeSortOrder({
    repoMap,
    sortBy,
    groupBy: args.groupBy,
    workspaceStatuses: args.workspaceStatuses
  })
  const sortedIds = useOrderHeldWhileEngaged(sortOrder.sortedIds, sortBy)
  const doneLaneOrder = useOrderHeldWhileEngaged(sortOrder.doneLaneOrder, sortBy)
  const {
    visibleWorktrees: rawVisibleWorktrees,
    pairedDeviceIdsByEnvironment,
    botListedWorktreeIdentities,
    relayedWslCopies
  } = useVisibleSidebarWorktrees({
    filterState: effectiveFilterState,
    sortBy,
    sortedIds,
    repoMap,
    worktreeLineageById: args.worktreeLineageById,
    defaultHostId,
    agentSendTargetWorktreeId: args.agentSendTargetWorktreeId,
    ignoreBotListed: skipBotHiddenFilter,
    ignoreHiddenProjects: isTabScope,
    ignoreRelayedWslCopies: projectWindowScope !== undefined
  })
  const repoOf = useMemo(() => createHostScopedRepoOf(repos, repoMap), [repos, repoMap])
  const lineageParentIdentities = useAppStoreWithHostStatuses(selectSidebarLineageParentIdentities)
  const visibleWorktrees = useMemo(
    () =>
      scopeWorktreesForProjectWindow({
        scope: projectWindowScope,
        allWorktrees: withoutArchivedSidebarRows(
          rawVisibleWorktrees,
          hiddenArchive,
          forcedVisibleWorktreeIds
        ),
        repoOf,
        defaultHostId,
        worktreeLineageById: args.worktreeLineageById,
        lineageParentIdentities
      }).scopedWorktrees,
    [
      projectWindowScope,
      rawVisibleWorktrees,
      hiddenArchive,
      forcedVisibleWorktreeIds,
      repoOf,
      defaultHostId,
      args.worktreeLineageById,
      lineageParentIdentities
    ]
  )
  const { worktrees: worktreesForRows } = useProjectRecencyHeldWhileEngaged(
    useMemo(() => ({ worktrees: visibleWorktrees }), [visibleWorktrees]),
    args.projectOrderBy
  )
  const scopedRepos = useMemo(
    () => (projectWindowScope ? filterReposForProjectWindow(repos, projectWindowScope) : repos),
    [projectWindowScope, repos]
  )
  const { scopedFolderWorkspaces, scopedProjectGroups } = useMemo(
    () =>
      scopeFolderWorkspacesForProjectWindow({
        scope: projectWindowScope,
        folderWorkspaces: withoutArchivedSidebarRows(
          folderWorkspaces,
          hiddenArchive,
          forcedVisibleWorktreeIds
        ),
        projectGroups: args.projectGroups,
        scopedRepos
      }),
    [
      folderWorkspaces,
      hiddenArchive,
      forcedVisibleWorktreeIds,
      args.projectGroups,
      projectWindowScope,
      scopedRepos
    ]
  )
  const visibleScope = useSidebarHostVisibleScope({
    filterState: effectiveFilterState,
    defaultHostId,
    repos: scopedRepos,
    repoMap,
    worktrees: args.allWorktrees,
    projectGroups: scopedProjectGroups,
    folderWorkspaces: scopedFolderWorkspaces,
    pairedDeviceIdsByEnvironment,
    botListedWorktreeIdentities: skipBotHiddenFilter ? undefined : botListedWorktreeIdentities,
    relayedWslCopies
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
        ? filterCollapsedGroupsForProjectWindow(args.collapsedGroups, projectWindowScope)
        : args.collapsedGroups,
    [args.collapsedGroups, projectWindowScope]
  )
  const rawRowModel = useSidebarSectionRows({
    groupBy: args.groupBy,
    sortBy: args.sortBy,
    projectOrderBy: args.projectOrderBy,
    pinnedDisplayPolicy: args.pinnedDisplayPolicy,
    defaultHostId,
    worktrees: worktreesForRows,
    doneLaneOrder,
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
    workspaceHostScope: effectiveFilterState.workspaceHostScope,
    ignoreHiddenProjects: isTabScope
  })
  // Held stamps only rank projects; cards show the live records.
  const liveSectionRows = useMemo(
    () =>
      worktreesForRows === visibleWorktrees
        ? rawRowModel.sectionRows
        : overlayWindowSectionRows(
            rawRowModel.sectionRows,
            indexWorktreesByIdentity(visibleWorktrees)
          ),
    [rawRowModel.sectionRows, visibleWorktrees, worktreesForRows]
  )
  const rowModel = useMemo(
    () =>
      projectWindowScope
        ? {
            ...rawRowModel,
            rows: filterRowsForProjectWindow(rawRowModel.rows, projectWindowScope),
            sectionRows: filterRowsForProjectWindow(liveSectionRows, projectWindowScope)
          }
        : { ...rawRowModel, sectionRows: liveSectionRows },
    [liveSectionRows, projectWindowScope, rawRowModel]
  )
  return { visibleWorktrees, visibleScope, externalWorktreeCards, rowModel }
}
