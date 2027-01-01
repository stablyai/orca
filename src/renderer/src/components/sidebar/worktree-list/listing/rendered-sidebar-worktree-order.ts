import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  buildImportedWorktreesCardCandidates,
  getExternalWorktreeNoticeFilterRepoIds
} from './imported-worktrees-card-candidates'
import { buildNewExternalWorktreesInboxCandidates } from './new-external-worktrees-inbox-candidates'
import {
  selectPendingWorktreeCreationKeys,
  toPendingCreationRefs
} from './pending-worktree-creation-keys'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { getProjectGroupingSettings } from '../../../../../../shared/project/grouping/project-grouping-settings'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { AppState } from '@/store/types'
import { withWorkspaceActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getHostDisplayLabelOverrides } from '../../../../../../shared/execution-host/host-setting-overrides'
import {
  getLocalExecutionHostLabel,
  getSettingsFocusedExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import {
  getIndexedAllWorktrees,
  getIndexedWorktreeMap
} from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { rankDoneLane } from '../../../../../../shared/sidebar-list/sorting/done-lane-recency'
import { windowProjectContentsReader } from './window-project-contents'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { planSidebarRows } from '../../../../../../shared/sidebar-list/sidebar-row-plan'
import { createSidebarPRGroupReader } from '../grouping/pr-group-key'
import { getPinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import type {
  HostSectionOption,
  HostSectionRow
} from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { mergeNoProjectRows } from './no-project-rows'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { renderSidebarFeedRows } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-rows'
import { orderHostSectionOptions } from '../../../../../../shared/sidebar-list/hosts/host-section-order'
import { buildSidebarHostOptions } from '../controls/sidebar-host-options'
import { getLogicalRepoOrderRankById } from '../../../../../../shared/sidebar-list/sections/project-section-order'
import { selectWorktreeListReviewCacheInputs } from './review-cache-inputs'
import {
  filterProjectGroupsForVisibleHosts,
  filterReposForVisibleHosts,
  getVisibleSidebarHostIdSet
} from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import { shouldFiltersHideAllRows } from './sidebar-empty-state-gate'
import { visibleSidebarFolders } from './use-host-visible-scope'
import { folderWorkspacesForRows } from './rank-folder-workspaces'
import { getEmptyProjectPlaceholderRepos } from '../../../../../../shared/sidebar-list/catalog/empty-project-placeholder-repos'
import { getHiddenMainCheckouts } from '#shared/sidebar-list/selection/hidden-main-checkouts'
import { applyProjectStatusFilter } from '#shared/sidebar-list/selection/visible-worktrees'
import { applySidebarWindowMarkers } from '#shared/sidebar-list/windows/sidebar-window-markers'
import { readHiddenVmCheckouts } from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import {
  selectWorkspaceBoardStatuses,
  selectWorkspaceStatusesForHost
} from '@/store/workspaces/status/host-workspace-status-columns'
import { createProjectStatusFilter, supportsProjectStatusFilter } from './project-status-filter'
import {
  indexHiddenProjects,
  NO_HIDDEN_PROJECTS
} from '../../../../../../shared/project/catalog/hidden-projects'
import {
  filterCollapsedGroupsForProjectWindow,
  filterReposForProjectWindow,
  scopeFolderWorkspacesForProjectWindow,
  type ProjectWindowScope
} from '../../../../../../shared/sidebar-list/project-window-scope'
import {
  withoutPoppedOutFolderWorkspaces,
  withoutPoppedOutProjectGroups,
  withoutPoppedOutRepos
} from '../../../../../../shared/sidebar-list/windows/popped-out-workspace-filter'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  withoutRelayedWslCopies,
  type RelayedWslCopies
} from '../../../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import { sweepsSleepingMainWorktrees } from '#shared/workspace-view/workspace-row-filters'
import type { WindowOwnershipLookup } from '../../../../../../shared/window-ownership/window-ownership-lookup'

function selectProjectStatusRows(
  state: AppState,
  listedWorktrees: readonly Worktree[],
  projectWindowScope?: ProjectWindowScope,
  forcedVisibleWorktreeIds?: readonly string[]
) {
  const projection = getProjectHostSetupProjectionFromState(state)
  const repoMap = getIndexedRepoMap(state.repos)
  const projectGrouping = {
    projects: projection.projects,
    projectHostSetups: projection.setups,
    groupingSettings: getProjectGroupingSettings(state.settings)
  }
  const projectStatusFilter = supportsProjectStatusFilter(projectWindowScope)
    ? createProjectStatusFilter(repoMap, projectGrouping, state.groupBy, (worktree) =>
        selectWorkspaceStatusesForHost(state, worktree)
      )
    : undefined
  return {
    repoMap,
    projectGrouping,
    ...applyProjectStatusFilter(listedWorktrees, projectStatusFilter, forcedVisibleWorktreeIds)
  }
}

function orderedHostOptions(state: AppState, statuses: RuntimeStatuses): HostSectionOption[] {
  return orderHostSectionOptions(
    buildSidebarHostOptions({
      repos: state.repos,
      sshTargetLabels: state.sshTargetLabels,
      sshConnectionStates: state.sshConnectionStates,
      settings: state.settings,
      runtimeEnvironments: state.runtimeEnvironments,
      runtimeStatusByEnvironmentId: statuses,
      hostLabelOverrides: getHostDisplayLabelOverrides(state.settings)
    }),
    state.workspaceHostOrder
  )
}

/** Adds the "No project" cards while no list is mounted; only the order and folding of rows matter then. */
export function withUnmountedNoProjectRows(
  state: AppState,
  statuses: RuntimeStatuses,
  rows: HostSectionRow[],
  homes: readonly FolderWorkspace[],
  collapsedGroups: ReadonlySet<string>
): HostSectionRow[] {
  if (homes.length === 0) {
    return rows
  }
  return mergeNoProjectRows({
    rows,
    homes,
    collapsedGroups,
    workspaceHostOrder: state.workspaceHostOrder,
    hostOptions: rows.some((row) => row.type === 'host-header')
      ? orderedHostOptions(state, statuses)
      : []
  })
}

export function computeRenderedSidebarRows(
  state: AppState,
  statuses: RuntimeStatuses,
  listedWorktrees: readonly Worktree[],
  projectWindowScope?: ProjectWindowScope,
  visibility?: {
    readonly hasFilters: boolean
    readonly forcedVisibleWorktreeIds?: readonly string[]
    readonly hideWorkspacesFromOtherDevices: boolean
    readonly botListedWorktreeIdentities?: ReadonlySet<string>
    readonly relayedWslCopies?: RelayedWslCopies
    readonly pairedDeviceIdsByEnvironment?: ReadonlyMap<string, string>
    readonly hidePoppedOutWorkspaces: boolean
    readonly windowOwnership: WindowOwnershipLookup
    readonly thisWindowKey: string
  },
  collapsedGroups = state.collapsedGroups
): HostSectionRow[] {
  if (projectWindowScope?.kind === 'pending') {
    return []
  }
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  const pinnedDisplayPolicy = getPinnedWorktreeDisplayPolicy(state.settings)
  const visibleHostIdSet = projectWindowScope
    ? null
    : getVisibleSidebarHostIdSet(state.visibleWorkspaceHostIds, state.workspaceHostScope)
  const allProjectGroups = state.projectGroups ?? []
  const effectiveRepos = projectWindowScope
    ? filterReposForProjectWindow(state.repos, projectWindowScope)
    : state.repos
  const { scopedFolderWorkspaces, scopedProjectGroups } = scopeFolderWorkspacesForProjectWindow({
    scope: projectWindowScope,
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: allProjectGroups,
    scopedRepos: effectiveRepos
  })
  const projectGroups = projectWindowScope ? scopedProjectGroups : allProjectGroups
  const { prCache } = selectWorktreeListReviewCacheInputs(
    state,
    state.groupBy,
    state.worktreeCardProperties
  )

  const { repoMap, projectGrouping, visibleWorktrees, statusFilteredRepoIds } =
    selectProjectStatusRows(
      state,
      listedWorktrees,
      projectWindowScope,
      visibility?.forcedVisibleWorktreeIds
    )
  const worktreesByRepo = selectWorktreesByRepo(state)
  const hiddenProjects =
    projectWindowScope?.kind === 'tab'
      ? NO_HIDDEN_PROJECTS
      : indexHiddenProjects(state.repos, defaultHostId)
  const effectiveFilterRepoIds = projectWindowScope ? [] : state.filterRepoIds
  const effectiveCollapsedGroups = projectWindowScope
    ? filterCollapsedGroupsForProjectWindow(collapsedGroups, projectWindowScope)
    : collapsedGroups
  const hostVisibleRepos = filterReposForVisibleHosts(
    effectiveRepos,
    visibleHostIdSet,
    defaultHostId
  )
  const pendingCreations = toPendingCreationRefs(
    selectPendingWorktreeCreationKeys(state.pendingWorktreeCreations)
  )
  const visibleRepos =
    !projectWindowScope && visibility
      ? withoutPoppedOutRepos(
          hostVisibleRepos,
          windowProjectContentsReader(
            getIndexedAllWorktrees(worktreesByRepo),
            visibility.botListedWorktreeIdentities,
            repoMap,
            defaultHostId,
            pendingCreations
          ),
          visibility.hidePoppedOutWorkspaces,
          visibility.windowOwnership,
          defaultHostId,
          visibility.thisWindowKey
        )
      : hostVisibleRepos
  // The mounted list's notice inputs: their rows decide which host sections exist.
  const noticeInputs = {
    repos: visibleRepos,
    allRepos: state.repos,
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    filterRepoIds: getExternalWorktreeNoticeFilterRepoIds(effectiveFilterRepoIds, effectiveRepos),
    settings: state.settings,
    visibilityDefaultsByHost: state.worktreeVisibilityDefaultsByHost
  }
  const repoOf = createHostScopedRepoOf(state.repos, repoMap)
  const placeholderRepos = getEmptyProjectPlaceholderRepos({
    groupBy: state.groupBy,
    repos: visibleRepos,
    worktreesByRepo,
    visibleWorktrees,
    filterRepoIds: effectiveFilterRepoIds,
    sweepsSleepingMainWorktrees: sweepsSleepingMainWorktrees({
      hideSleepingWorkspaces: !state.showSleepingWorkspaces,
      alwaysShowDefaultBranchWorkspace: state.alwaysShowDefaultBranchWorkspace
    }),
    hideDefaultBranchWorkspace: state.hideDefaultBranchWorkspace,
    repoOf,
    hiddenProjects,
    statusFilteredRepoIds,
    statusOnly: !!projectWindowScope,
    pendingVmRepoIds: readHiddenVmCheckouts().repoIds
  })
  const importedWorktreesByRepo = buildImportedWorktreesCardCandidates(noticeInputs)
  const hiddenDevices = visibility?.hideWorkspacesFromOtherDevices
    ? visibility.pairedDeviceIdsByEnvironment
    : undefined
  const hostFolders = visibleSidebarFolders(
    scopedFolderWorkspaces,
    projectGroups,
    visibleHostIdSet,
    defaultHostId,
    visibility?.botListedWorktreeIdentities,
    hiddenDevices
  )
  const foldersHere = withoutPoppedOutFolderWorkspaces(
    hostFolders,
    visibility?.hidePoppedOutWorkspaces,
    visibility?.windowOwnership,
    visibility?.thisWindowKey
  )
  const folderWorkspaces = withoutRelayedWslCopies(
    foldersHere,
    getFolderWorkspaceHostIdentity,
    visibility?.relayedWslCopies
  )
  if (
    shouldFiltersHideAllRows({
      hasFilters: visibility?.hasFilters ?? false,
      visibleWorktreeCount: visibleWorktrees.length,
      visibleFolderWorkspaceCount: folderWorkspaces.length,
      placeholderRepoCount: placeholderRepos.size,
      importedWorktreeCardCount: importedWorktreesByRepo.size
    })
  ) {
    return []
  }
  const rankingRows = (rows: Worktree[]): Worktree[] =>
    state.projectOrderBy === 'recent' ? withWorkspaceActivityStamps(rows, state) : rows
  const { groupBy, sortBy } = state
  const workspaceStatuses = selectWorkspaceBoardStatuses(state)
  // Build the host registry only when sections may affect order; zero/one-host cases still safely no-op.
  const hostScoped = visibleHostIdSet !== null
  const plan = planSidebarRows({
    groupBy,
    sortBy,
    worktrees: rankingRows([...visibleWorktrees]),
    doneLaneOrder: rankDoneLane(
      withWorkspaceActivityStamps(visibleWorktrees, state),
      { groupBy, sortBy, workspaceStatuses },
      Date.now()
    ),
    repoMap,
    repos: state.repos,
    repoOfWorktree: repoOf,
    prGroupOf: createSidebarPRGroupReader(repoMap, prCache),
    repoOrder: getLogicalRepoOrderRankById(state.repos.map((repo) => repo.id)),
    workspaceStatuses,
    projectOrderBy: state.projectOrderBy,
    lineageById: state.worktreeLineageById,
    lineageParentIdentities: selectSidebarLineageParentIdentities(state, statuses),
    worktreeMap: getIndexedWorktreeMap(worktreesByRepo),
    nestLineage: true,
    projectGroups: projectWindowScope
      ? scopedProjectGroups
      : withoutPoppedOutProjectGroups(
          filterProjectGroupsForVisibleHosts(projectGroups, visibleHostIdSet, defaultHostId),
          { repos: hostVisibleRepos, folderWorkspaces: hostFolders },
          { repos: visibleRepos, folderWorkspaces: foldersHere }
        ),
    placeholderRepos,
    importedWorktreesByRepo,
    newExternalWorktreesInboxByRepo: buildNewExternalWorktreesInboxCandidates(noticeInputs),
    pendingCreations,
    projectGrouping,
    folderWorkspaces: folderWorkspacesForRows(folderWorkspaces, state),
    // Why no hostLabelById: it only feeds display-only host context labels, never row order.
    defaultHostId,
    pinnedDisplayPolicy,
    filterRepoIds: effectiveFilterRepoIds,
    hiddenProjects,
    activityOnlyWorktrees:
      groupBy === 'repo' && state.projectOrderBy === 'recent'
        ? rankingRows(
            getHiddenMainCheckouts({
              repos: visibleRepos,
              worktreesByRepo,
              visibleWorktrees,
              repoOf,
              defaultHostId,
              hiddenDevices,
              botListed: visibility?.botListedWorktreeIdentities
            })
          )
        : undefined,
    hostScoped
  })

  // Same collapse flow as the mounted list, so shortcuts never target a row it hides.
  const rows = hostScoped
    ? renderSidebarFeedRows(
        {
          plan,
          hostScoped,
          workspaceHostOrder: state.workspaceHostOrder,
          orderedHostOptions: orderedHostOptions(state, statuses)
        },
        {
          workspaceHostScope: state.workspaceHostScope,
          visibleWorkspaceHostIds: state.visibleWorkspaceHostIds,
          defaultHostId,
          localHostLabel: getLocalExecutionHostLabel()
        },
        effectiveCollapsedGroups
      ).sectionRows
    : plan.render(effectiveCollapsedGroups)
  if (projectWindowScope || !visibility) {
    return rows
  }
  return applySidebarWindowMarkers({
    rows,
    visibleWorktrees,
    groupBy,
    thisWindowKey: visibility.thisWindowKey,
    ownership: visibility.windowOwnership,
    repoMap,
    repos: state.repos,
    collapsedGroups: effectiveCollapsedGroups,
    hasFilters: visibility.hasFilters,
    hidePoppedOut: visibility.hidePoppedOutWorkspaces
  })
}
