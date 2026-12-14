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
import { selectPendingWorktreeCreationKeys } from './pending-worktree-creation-keys'
import { filterDesktopPendingCreationsForGroupFilter } from './pending-creation-group-filter'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { getProjectGroupingSettings } from '../../../../../../shared/project/grouping/project-grouping-settings'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getHostDisplayLabelOverrides } from '../../../../../../shared/execution-host/host-setting-overrides'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getLocalExecutionHostLabel,
  getSettingsFocusedExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { planSidebarRows } from '../../../../../../shared/sidebar-list/sidebar-row-plan'
import { createSidebarPRGroupReader } from '../grouping/pr-group-key'
import { getPinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { renderSidebarFeedRows } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-rows'
import { orderHostSectionOptions } from '../../../../../../shared/sidebar-list/hosts/host-section-order'
import { buildSidebarHostOptions } from '../controls/sidebar-host-options'
import { getLogicalRepoOrderRankById } from '../../../../../../shared/sidebar-list/sections/project-section-order'
import { selectWorktreeListReviewCacheInputs } from './review-cache-inputs'
import {
  filterFolderWorkspacesForVisibleHosts,
  filterProjectGroupsForVisibleHosts,
  filterReposForVisibleHosts,
  getVisibleSidebarHostIdSet
} from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import {
  filterFolderWorkspacesForGroupFilter,
  filterProjectGroupsForGroupFilter,
  filterReposForGroupFilter
} from '../../../../../../shared/workspace-view/project-group-filter'
import { getEmptyProjectPlaceholderRepoIds } from '../../../../../../shared/sidebar-list/catalog/empty-project-placeholder-repos'
import { readHiddenVmCheckouts } from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import { selectWorkspaceBoardStatuses } from '@/store/workspaces/status/host-workspace-status-columns'
import { indexHiddenProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import {
  filterCollapsedGroupsForProjectWindow,
  filterReposForProjectWindow,
  scopeFolderWorkspacesForProjectWindow,
  type ProjectWindowScope
} from '../../../../../../shared/sidebar-list/project-window-scope'
import {
  withoutPoppedOutFolderWorkspaces,
  withoutPoppedOutRepos
} from '../../../../../../shared/sidebar-list/windows/popped-out-workspace-filter'
import type { WindowOwnershipLookup } from '../../../../../../shared/window-ownership/window-ownership-lookup'

export function computeRenderedSidebarRows(
  state: AppState,
  statuses: RuntimeStatuses,
  visibleWorktrees: readonly Worktree[],
  projectWindowScope?: ProjectWindowScope,
  poppedOutFilter?: {
    readonly hidePoppedOutWorkspaces: boolean
    readonly windowOwnership: WindowOwnershipLookup
    readonly thisWindowKey: string
  }
): HostSectionRow[] {
  if (projectWindowScope?.kind === 'pending') {
    return []
  }
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  const pinnedDisplayPolicy = getPinnedWorktreeDisplayPolicy(state.settings)
  const projection = getProjectHostSetupProjectionFromState(state)
  const visibleHostIdSet = projectWindowScope
    ? null
    : getVisibleSidebarHostIdSet(state.visibleWorkspaceHostIds, state.workspaceHostScope)
  const allProjectGroups = state.projectGroups ?? []
  const { scopedFolderWorkspaces, scopedProjectGroups } = scopeFolderWorkspacesForProjectWindow({
    scope: projectWindowScope,
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: allProjectGroups
  })
  const projectGroups = projectWindowScope ? scopedProjectGroups : allProjectGroups
  const { prCache } = selectWorktreeListReviewCacheInputs(
    state,
    state.groupBy,
    state.worktreeCardProperties
  )

  const repoMap = getIndexedRepoMap(state.repos)
  const worktreesByRepo = selectWorktreesByRepo(state)
  const hiddenProjects = indexHiddenProjects(state.repos, defaultHostId)
  const effectiveRepos = projectWindowScope
    ? filterReposForProjectWindow(state.repos, projectWindowScope)
    : state.repos
  const effectiveFilterRepoIds = projectWindowScope ? [] : state.filterRepoIds
  const effectiveCollapsedGroups = projectWindowScope
    ? filterCollapsedGroupsForProjectWindow(state.collapsedGroups)
    : state.collapsedGroups
  const hostVisibleRepos = filterReposForVisibleHosts(
    effectiveRepos,
    visibleHostIdSet,
    defaultHostId
  )
  const groupFilteredRepos = projectWindowScope
    ? hostVisibleRepos
    : filterReposForGroupFilter(hostVisibleRepos, state.filterProjectGroupIds)
  const visibleRepos =
    !projectWindowScope && poppedOutFilter
      ? withoutPoppedOutRepos(
          groupFilteredRepos,
          poppedOutFilter.hidePoppedOutWorkspaces,
          poppedOutFilter.windowOwnership,
          defaultHostId,
          poppedOutFilter.thisWindowKey
        )
      : groupFilteredRepos
  // The mounted list's notice inputs: their rows decide which host sections exist.
  const noticeInputs = {
    repos: visibleRepos,
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    filterRepoIds: getExternalWorktreeNoticeFilterRepoIds(effectiveFilterRepoIds, effectiveRepos),
    settings: state.settings,
    visibilityDefaultsByHost: state.worktreeVisibilityDefaultsByHost
  }
  const plan = planSidebarRows({
    groupBy: state.groupBy,
    sortBy: state.sortBy,
    worktrees: [...visibleWorktrees],
    repoMap,
    repos: state.repos,
    prGroupOf: createSidebarPRGroupReader(repoMap, prCache),
    repoOrder: getLogicalRepoOrderRankById(state.repos.map((repo) => repo.id)),
    workspaceStatuses: selectWorkspaceBoardStatuses(state),
    projectOrderBy: state.projectOrderBy,
    lineageById: state.worktreeLineageById,
    lineageParentIdentities: selectSidebarLineageParentIdentities(state, statuses),
    worktreeMap: getIndexedWorktreeMap(worktreesByRepo),
    nestLineage: true,
    projectGroups: projectWindowScope
      ? scopedProjectGroups
      : filterProjectGroupsForGroupFilter(
          filterProjectGroupsForVisibleHosts(projectGroups, visibleHostIdSet, defaultHostId),
          state.filterProjectGroupIds
        ),
    // Same empty-project headers as the mounted list.
    placeholderRepoIds: projectWindowScope
      ? new Set<string>()
      : getEmptyProjectPlaceholderRepoIds({
          groupBy: state.groupBy,
          repos: visibleRepos,
          worktreesByRepo,
          visibleWorktrees,
          filterRepoIds: effectiveFilterRepoIds,
          hiddenProjects,
          pendingVmRepoIds: readHiddenVmCheckouts().repoIds
        }),
    importedWorktreesByRepo: buildImportedWorktreesCardCandidates(noticeInputs),
    newExternalWorktreesInboxByRepo: buildNewExternalWorktreesInboxCandidates(noticeInputs),
    pendingCreations: filterDesktopPendingCreationsForGroupFilter({
      pendingCreationKeys: selectPendingWorktreeCreationKeys(state.pendingWorktreeCreations),
      pendingWorktreeCreations: state.pendingWorktreeCreations,
      filterProjectGroupIds: state.filterProjectGroupIds,
      repos: state.repos,
      repoMap
    }),
    projectGrouping: {
      projects: projection.projects,
      projectHostSetups: projection.setups,
      groupingSettings: getProjectGroupingSettings(state.settings)
    },
    folderWorkspaces: projectWindowScope
      ? scopedFolderWorkspaces
      : filterFolderWorkspacesForGroupFilter(
          withoutPoppedOutFolderWorkspaces(
            filterFolderWorkspacesForVisibleHosts(
              selectFolderWorkspaces(state),
              projectGroups,
              visibleHostIdSet,
              defaultHostId
            ),
            poppedOutFilter?.hidePoppedOutWorkspaces,
            poppedOutFilter?.windowOwnership,
            poppedOutFilter?.thisWindowKey
          ),
          state.filterProjectGroupIds
        ),
    // Why no hostLabelById: it only feeds display-only host context labels, never row order.
    defaultHostId,
    pinnedDisplayPolicy,
    filterRepoIds: effectiveFilterRepoIds,
    hiddenProjects
  })

  // Build the host registry only when sections may affect order; zero/one-host cases still safely no-op.
  const hostScoped =
    !projectWindowScope &&
    (state.workspaceHostScope !== ALL_EXECUTION_HOSTS_SCOPE ||
      state.visibleWorkspaceHostIds != null)
  // Same collapse flow as the mounted list, so shortcuts never target a row it hides.
  return hostScoped
    ? renderSidebarFeedRows(
        {
          plan,
          hostScoped,
          orderedHostOptions: orderHostSectionOptions(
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
}
