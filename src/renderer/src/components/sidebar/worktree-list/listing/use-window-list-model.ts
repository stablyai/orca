import { useMemo } from 'react'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { unionSets } from '#shared/collections/set-union'
import {
  filterCollapsedGroupsForProjectWindow,
  filterReposForProjectWindow,
  filterRowsForProjectWindow,
  scopeFolderWorkspacesForProjectWindow,
  scopeWorktreesForProjectWindow,
  shouldSkipBotHiddenFilter
} from '../../../../../../shared/sidebar-list/project-window-scope'
import { sweepsSleepingMainWorktrees } from '#shared/workspace-view/workspace-row-filters'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Repo } from '#shared/repository/repo-types'
import type { SidebarListModel, SidebarListModelArgs } from './sidebar-list-model'
import { useSidebarExternalWorktreeCards } from './use-external-worktree-cards'
import { useSidebarHostVisibleScope } from './use-host-visible-scope'
import { useSidebarSectionRows } from './use-section-rows'
import { useHiddenMainCheckouts, useProjectRecencyRows } from './use-hidden-main-checkouts'
import { useFolderWorkspaceOrder } from './use-folder-workspace-order'
import { useSidebarWorktreeSortOrder } from './use-sort-order'
import { useOrderHeldWhileEngaged, useProjectRecencyHeldWhileEngaged } from './use-order-hold'
import { getWindowSidebarFilters } from '@/lib/workspace/sidebar-visibility/sidebar-filter-actions'
import { useVisibleSidebarWorktrees } from './use-visible-worktrees'
import {
  indexFoldersByKey,
  indexWorktreesByIdentity,
  overlayWindowSectionRows
} from './window-record-overlay'

const NO_REPOS: readonly Repo[] = []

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
    filterHiddenIdentities: filterHiddenWorktreeIdentities,
    forcedVisibleIdentities,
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
        allWorktrees: rawVisibleWorktrees,
        repoOf,
        defaultHostId,
        worktreeLineageById: args.worktreeLineageById,
        lineageParentIdentities
      }).scopedWorktrees,
    [
      projectWindowScope,
      rawVisibleWorktrees,
      repoOf,
      defaultHostId,
      args.worktreeLineageById,
      lineageParentIdentities
    ]
  )
  const scopedRepos = useMemo(
    () => (projectWindowScope ? filterReposForProjectWindow(repos, projectWindowScope) : repos),
    [projectWindowScope, repos]
  )
  const { scopedFolderWorkspaces, scopedProjectGroups } = useMemo(
    () =>
      scopeFolderWorkspacesForProjectWindow({
        scope: projectWindowScope,
        folderWorkspaces,
        projectGroups: args.projectGroups,
        scopedRepos
      }),
    [folderWorkspaces, args.projectGroups, projectWindowScope, scopedRepos]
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
    relayedWslCopies,
    forcedVisibleIdentities
  })
  const { filterHiddenFolderIdentities, visibleReposForRows, visibleFolderWorkspacesForRows } =
    visibleScope
  const filterHiddenIdentities = useMemo(
    () => unionSets(filterHiddenWorktreeIdentities, filterHiddenFolderIdentities),
    [filterHiddenWorktreeIdentities, filterHiddenFolderIdentities]
  )
  const ranksByActivity = args.groupBy === 'repo' && args.projectOrderBy === 'recent'
  const hiddenMainCheckouts = useHiddenMainCheckouts({
    repos: ranksByActivity ? visibleReposForRows : NO_REPOS,
    visibleWorktrees,
    repoOf,
    defaultHostId,
    hiddenDevices: effectiveFilterState.hideWorkspacesFromOtherDevices
      ? pairedDeviceIdsByEnvironment
      : undefined,
    botListed: skipBotHiddenFilter ? undefined : botListedWorktreeIdentities
  })
  const recencyRows = useProjectRecencyRows(
    visibleWorktrees,
    hiddenMainCheckouts,
    visibleFolderWorkspacesForRows,
    ranksByActivity
  )
  // One snapshot for every ranking row, so a checkout keeps its stamp when a filter shows or hides it.
  const heldRecency = useProjectRecencyHeldWhileEngaged(recencyRows, args.projectOrderBy)
  const [worktreesForRows, activityOnlyWorktrees] = useMemo(
    () => [
      heldRecency.worktrees.slice(0, visibleWorktrees.length),
      heldRecency.worktrees.slice(visibleWorktrees.length)
    ],
    [heldRecency.worktrees, visibleWorktrees.length]
  )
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
    visibleFolderWorkspacesForRows: selectFolderWorkspaces(heldRecency),
    importedWorktreesByRepo: externalWorktreeCards.importedWorktreesByRepo,
    newExternalWorktreesInboxByRepo: externalWorktreeCards.newExternalWorktreesInboxByRepo,
    filterRepoIds: effectiveFilterState.filterRepoIds,
    sweepsSleepingMainWorktrees: sweepsSleepingMainWorktrees({
      hideSleepingWorkspaces: !effectiveFilterState.showSleepingWorkspaces,
      alwaysShowDefaultBranchWorkspace: effectiveFilterState.alwaysShowDefaultBranchWorkspace
    }),
    // A project's own window needs no stand-in header.
    hideDefaultBranchWorkspace:
      !projectWindowScope && effectiveFilterState.hideDefaultBranchWorkspace,
    visibleWorkspaceHostIds: effectiveFilterState.visibleWorkspaceHostIds,
    workspaceHostScope: effectiveFilterState.workspaceHostScope,
    ignoreHiddenProjects: isTabScope,
    activityOnlyWorktrees
  })
  // Live and held stamps only rank projects; cards show the records.
  const liveSectionRows = useMemo(
    () =>
      args.projectOrderBy === 'recent'
        ? overlayWindowSectionRows(
            rawRowModel.sectionRows,
            indexWorktreesByIdentity(visibleWorktrees),
            indexFoldersByKey(visibleFolderWorkspacesForRows, args.projectGroups),
            args.projectGroups
          )
        : rawRowModel.sectionRows,
    [
      rawRowModel.sectionRows,
      visibleWorktrees,
      visibleFolderWorkspacesForRows,
      args.projectGroups,
      args.projectOrderBy
    ]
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
  return { visibleWorktrees, filterHiddenIdentities, visibleScope, externalWorktreeCards, rowModel }
}
