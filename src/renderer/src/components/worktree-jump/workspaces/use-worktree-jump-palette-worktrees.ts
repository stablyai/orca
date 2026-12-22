import { useMemo } from 'react'
import { getStructuredChatWorktreeIds } from '@/components/sidebar/worktree-list/listing/visible-worktree-activity-inputs'
import { filterWorkspaceRows } from '../../../../../shared/workspace-view/workspace-row-filters'
import { buildDesktopWorkspaceRowFactReader } from '@/components/sidebar/worktree-list/listing/desktop-workspace-row-facts'
import { sortWorktreesSmart } from '../../../../../shared/sidebar-list/sorting/smart-sort'
import { buildWorktreeChecksReviewIndex } from '@/components/cmd-j/worktree-checks-review-index'
import { getLiveAgentStatusByWorktreeId } from '@/lib/workspace/activity/worktree-activity-state'
import { orderEmptyQueryWorktrees } from '@/lib/workspace/search/palette/order-empty-query-worktrees'
import {
  getWorktreePaletteSearchScope,
  isPaletteSearchableWorktree,
  searchWorktreeDocuments
} from '@/lib/workspace/search/worktrees/worktree-palette-search'
import * as palette from '@/lib/workspace/search/palette-repo-resolution'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '../../../../../shared/workspace-view/workspace-creator-visibility'
import { indexHiddenProjects } from '../../../../../shared/project/catalog/hidden-projects'
import type { Worktree } from '../../../../../shared/worktree/types'
import { EMPTY_SORTED_WORKTREES } from '../worktree-jump-palette-model'
import { buildWorktreeJumpPaletteDocumentIndex } from '../tabs/worktree-jump-palette-document-index'
import {
  buildWorktreeJumpPaletteWorktreeMaps,
  createPaletteWorktreeArrayReuse
} from './worktree-jump-palette-worktree-maps'
import type { WorktreeJumpPaletteWorktreesInput } from './worktree-jump-palette-worktrees-input'

const NO_FALLBACK_REPOS = new Map<string, never>()

export function useWorktreeJumpPaletteWorktrees({
  paletteSearchQuery,
  paletteSearchContext,
  repos,
  worktreesByRepo,
  agentStatusByPaneKey,
  tabsByWorktree,
  workspaces,
  filterPredicate,
  hideDefaultBranchWorkspace,
  hideAutomationGeneratedWorkspaces,
  hideCliCreatedWorkspaces,
  hideDetachedHeadWorkspaces,
  hideMergedWorkspaces,
  hideWorkspacesFromOtherDevices,
  showSleepingWorkspaces,
  alwaysShowDefaultBranchWorkspace,
  ptyIdsByTabId,
  browserTabsByWorktree,
  unifiedTabsByWorktree,
  structuredChatSleptAtByPaneKey,
  activeWorktreeId,
  activeWorkspaceExecutionHostId,
  runtimeEnvironments,
  runtimeStatusByEnvironmentId,
  lastVisitedAtByWorktreeId,
  paletteStatusInputsActive,
  repoMap,
  runtimePaneTitlesByTabId,
  migrationUnsupportedByPtyId,
  terminalLayoutsByTabId,
  repoByHostIdentity,
  hostOptions,
  hostFilterActive,
  defaultHostId,
  prCache,
  hostedReviewCache,
  settings,
  issueCache,
  workspacePortScan
}: WorktreeJumpPaletteWorktreesInput) {
  const hasQuery = paletteSearchQuery.length > 0
  const isLoading = repos.length > 0 && Object.keys(worktreesByRepo).length === 0
  const worktreeIdsWithLiveAgent = useMemo(
    () =>
      new Set(
        // The palette recomputes this snapshot when status inputs change; the
        // clock intentionally reflects the render that performs that snapshot.
        // oxlint-disable-next-line react/purity
        getLiveAgentStatusByWorktreeId(agentStatusByPaneKey, tabsByWorktree, Date.now()).keys()
      ),
    [agentStatusByPaneKey, tabsByWorktree]
  )
  const pairedDeviceIdsByEnvironment = useMemo(
    () =>
      hideWorkspacesFromOtherDevices
        ? getPairedDeviceIdsByEnvironment(runtimeEnvironments, runtimeStatusByEnvironmentId)
        : EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    [hideWorkspacesFromOtherDevices, runtimeEnvironments, runtimeStatusByEnvironmentId]
  )
  const worktreeIdsWithStructuredChat = getStructuredChatWorktreeIds(
    showSleepingWorkspaces,
    unifiedTabsByWorktree,
    structuredChatSleptAtByPaneKey
  )
  const hiddenProjects = useMemo(
    () => indexHiddenProjects(repos, defaultHostId),
    [repos, defaultHostId]
  )
  const emptyQueryVisibleWorktrees = useMemo(() => {
    // Why no project or host scope: the palette ignores the sidebar's scope; filterPredicate scopes it.
    const visible = filterWorkspaceRows(
      workspaces,
      {
        hideSleepingWorkspaces: !showSleepingWorkspaces,
        alwaysShowDefaultBranchWorkspace,
        hideDefaultBranchWorkspace,
        hideAutomationGeneratedWorkspaces,
        hideCliCreatedWorkspaces,
        hideDetachedHeadWorkspaces,
        hideWorkspacesFromOtherDevices,
        hideMergedWorkspaces,
        filterRepoIds: [],
        visibleHostIds: null
      },
      buildDesktopWorkspaceRowFactReader({
        repoMap,
        // Why: another host's row for the same repo ID must not lend its cached review.
        reviewRepoOf: (worktree) =>
          palette.resolvePaletteRepoForWorktree(worktree, NO_FALLBACK_REPOS, repoByHostIdentity),
        hiddenProjects,
        defaultHostId,
        pairedDeviceIdsByEnvironment,
        tabsByWorktree,
        ptyIdsByTabId,
        browserTabsByWorktree,
        worktreeIdsWithLiveAgent,
        worktreeIdsWithStructuredChat,
        prCache: hideMergedWorkspaces ? prCache : null
      })
    )
    return filterPredicate ? visible.filter(filterPredicate.matchesWorktree) : visible
  }, [
    workspaces,
    alwaysShowDefaultBranchWorkspace,
    browserTabsByWorktree,
    filterPredicate,
    hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces,
    hideDefaultBranchWorkspace,
    hideDetachedHeadWorkspaces,
    hideMergedWorkspaces,
    prCache,
    hideWorkspacesFromOtherDevices,
    pairedDeviceIdsByEnvironment,
    ptyIdsByTabId,
    repoMap,
    repoByHostIdentity,
    hiddenProjects,
    defaultHostId,
    showSleepingWorkspaces,
    tabsByWorktree,
    worktreeIdsWithLiveAgent,
    worktreeIdsWithStructuredChat
  ])
  const { visibleWorktreesForState, switchableWorktreesForRows } = useMemo(
    () =>
      orderEmptyQueryWorktrees({
        visibleWorktrees: emptyQueryVisibleWorktrees,
        activeWorktreeId,
        activeWorkspaceExecutionHostId,
        lastVisitedAtByWorktreeId
      }),
    [
      emptyQueryVisibleWorktrees,
      activeWorktreeId,
      activeWorkspaceExecutionHostId,
      lastVisitedAtByWorktreeId
    ]
  )
  const searchScopeWorktrees = useMemo(() => {
    const scope = getWorktreePaletteSearchScope({
      hasQuery,
      allWorktrees: workspaces,
      emptyQueryWorktrees: switchableWorktreesForRows,
      hiddenProjects
    })
    return hasQuery && filterPredicate ? scope.filter(filterPredicate.matchesWorktree) : scope
  }, [workspaces, filterPredicate, hasQuery, switchableWorktreesForRows, hiddenProjects])
  const reuseSortedWorktrees = useMemo(() => createPaletteWorktreeArrayReuse(), [])
  const browserSortedWorktrees = useMemo(() => {
    if (!paletteStatusInputsActive) {
      return reuseSortedWorktrees(EMPTY_SORTED_WORKTREES)
    }
    const scope = filterPredicate ? workspaces.filter(filterPredicate.matchesWorktree) : workspaces
    return reuseSortedWorktrees(
      sortWorktreesSmart(
        scope,
        tabsByWorktree,
        repoMap,
        agentStatusByPaneKey,
        runtimePaneTitlesByTabId,
        ptyIdsByTabId,
        migrationUnsupportedByPtyId,
        terminalLayoutsByTabId
      )
    )
  }, [
    reuseSortedWorktrees,
    paletteStatusInputsActive,
    workspaces,
    filterPredicate,
    tabsByWorktree,
    repoMap,
    agentStatusByPaneKey,
    runtimePaneTitlesByTabId,
    ptyIdsByTabId,
    migrationUnsupportedByPtyId,
    terminalLayoutsByTabId
  ])
  const sortedWorktrees = useMemo(
    () =>
      hasQuery
        ? browserSortedWorktrees.filter((worktree) =>
            isPaletteSearchableWorktree(worktree, hiddenProjects)
          )
        : searchScopeWorktrees,
    [hasQuery, browserSortedWorktrees, searchScopeWorktrees, hiddenProjects]
  )
  const paletteWorktreeIndex = useMemo(
    () => palette.buildPaletteWorktreeIndex(browserSortedWorktrees),
    [browserSortedWorktrees]
  )
  const resolveWorktree = useMemo(
    () =>
      (worktreeId: string, hostId: Worktree['hostId'] | undefined): Worktree | undefined =>
        palette.resolvePaletteWorktree(paletteWorktreeIndex, worktreeId, hostId),
    [paletteWorktreeIndex]
  )
  const { worktreeMap, worktreeOrder } = useMemo(
    () => buildWorktreeJumpPaletteWorktreeMaps(browserSortedWorktrees),
    [browserSortedWorktrees]
  )
  const checksReviewByWorktree = useMemo(
    () =>
      buildWorktreeChecksReviewIndex({
        worktrees: workspaces,
        repoByHostIdentity,
        prCache,
        hostedReviewCache,
        settings
      }),
    [workspaces, hostedReviewCache, prCache, repoByHostIdentity, settings]
  )
  const worktreeDocuments = useMemo(
    () =>
      buildWorktreeJumpPaletteDocumentIndex({
        worktrees: workspaces,
        repoMap,
        repoByHostIdentity,
        hostOptions,
        hostFilterActive,
        prCache,
        issueCache,
        workspacePortScan,
        checksReviewByWorktree
      }),
    [
      workspaces,
      checksReviewByWorktree,
      hostFilterActive,
      hostOptions,
      issueCache,
      prCache,
      repoByHostIdentity,
      repoMap,
      workspacePortScan
    ]
  )
  const worktreeMatches = useMemo(
    () =>
      searchWorktreeDocuments({
        worktrees: sortedWorktrees,
        query: paletteSearchQuery,
        documents: worktreeDocuments,
        repoMap,
        repoMapByHostIdentity: repoByHostIdentity,
        checksReviewByWorktree,
        context: paletteSearchContext,
        lastVisitedAtByWorktreeId
      }),
    [
      checksReviewByWorktree,
      lastVisitedAtByWorktreeId,
      paletteSearchQuery,
      paletteSearchContext,
      repoByHostIdentity,
      repoMap,
      sortedWorktrees,
      worktreeDocuments
    ]
  )
  return {
    hasQuery,
    isLoading,
    visibleWorktreesForState,
    switchableWorktreesForRows,
    searchScopeWorktrees,
    browserSortedWorktrees,
    worktreeMap,
    resolveWorktree,
    paletteWorktreeIndex,
    worktreeOrder,
    worktreeMatches
  }
}

export type WorktreeJumpPaletteWorktrees = ReturnType<typeof useWorktreeJumpPaletteWorktrees>
