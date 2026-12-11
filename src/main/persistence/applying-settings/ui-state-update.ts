import { normalizeGitGraphFilters } from '../../../shared/git/history/git-graph-filters'
import { normalizeExplorerDisplayRootByWorktree } from '../../../shared/file-listing/file-explorer-display-root'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { getDefaultUIState } from '../../../shared/orca-profiles/constants'
import { capActivityReadMarks } from '../../../shared/agent-status/activity-marks/activity-mark-patch'
import { normalizeAgentActivityDisplayMode } from '../../../shared/agent-status/presentation/agent-activity-display-mode'
import { normalizeWorktreeCardProperties } from '../../../shared/worktree/row-display/card-properties'
import {
  normalizeWorkspaceStatuses,
  clampWorkspaceBoardColumnWidth,
  clampWorkspaceBoardOpacity
} from '../../../shared/workspace/status/workspace-statuses'
import { normalizeUsagePercentageDisplay } from '../../../shared/agent-usage/display/usage-percentage-display'
import { normalizeStatusBarUsageMode } from '../../../shared/status-bar/status-bar-usage-mode'
import { normalizeStatusBarUsageFormat } from '../../../shared/status-bar/status-bar-usage-format'
import { clampMarkdownTocPanelWidth } from '../../../shared/editor/markdown/markdown-toc-panel-width'
import { normalizeSidebarBotsHeight } from '../../../shared/sidebar-bots-height'
import { clampCombinedDiffFileTreeWidth } from '../../../shared/source-control/diff/combined-diff-file-tree-width'
import {
  normalizeExecutionHostScope,
  normalizeVisibleExecutionHostIds,
  normalizeExecutionHostOrder
} from '../../../shared/execution-host/execution-host'
import { workspaceHostScopeForVisibleHosts } from '../../../shared/workspace-view/workspace-host-visibility'
import { normalizeManualRepoOrder } from '../../../shared/repository/manual-repo-order'
import { normalizeBrowserPageZoomLevel } from '../../../shared/browser/site-settings/browser-page-zoom'
import { normalizeFeatureTipIds } from '../../../shared/feature-education/feature-tips'
import { normalizeContextualTourIds } from '../../../shared/feature-education/contextual-tours/contextual-tours'
import { normalizeFeatureInteractions } from '../../../shared/feature-education/interactions/feature-interactions'
import { mergeWorkspaceCleanupUIState } from '../../../shared/workspace-cleanup/workspace-cleanup-ui-state'
import { persistedUIValuesEqual } from '../../../shared/collections/persisted-ui-equality'
import {
  PROTECTED_SECRET_SLOT,
  type ProtectedSecretPersistence
} from '../../credentials/protected-secret-persistence'
import {
  normalizeGroupBy,
  normalizeProjectOrderBy,
  normalizeNotificationsMutedByWorktree,
  normalizeRightSidebarExplorerView,
  normalizeRightSidebarTab,
  normalizeShowDotfilesByWorktree,
  normalizeSortBy
} from './ui-selection-normalization'
import {
  mergeContextualTourSeenIds,
  mergeFeatureTipSeenIds,
  mergeFeatureInteractions,
  stripMainOwnedTelemetryMarkerFromUI
} from './ui-interaction-merge'

export type UIUpdateOperations = {
  state: PersistedState
  removeRetainedBlob: (
    slot: Parameters<ProtectedSecretPersistence['removeRetainedBlob']>[0]
  ) => void
  setActiveView: (activeView: PersistedState['ui']['activeView'] | undefined) => boolean
  getUI: () => PersistedState['ui']
  scheduleSave: () => void
  notifyUIChanged: (originWebContentsId?: number) => void
}

// Tracks UI snapshots produced by updatePersistedUI so untouched normalized maps/arrays can be reused by reference.
const normalizedUIStates = new WeakSet<object>()

export function updatePersistedUI(
  operations: UIUpdateOperations,
  updates: Partial<PersistedState['ui']>,
  options: { originWebContentsId?: number } = {}
): void {
  const clearsProtectedSecret =
    'browserKagiSessionLink' in updates && !updates.browserKagiSessionLink
  if (clearsProtectedSecret) {
    operations.removeRetainedBlob(PROTECTED_SECRET_SLOT.browserKagiSessionLink)
  }
  const sanitizedUpdates = stripMainOwnedTelemetryMarkerFromUI(updates)
  const { activeView, ...durableUpdates } = sanitizedUpdates
  // Read and clear stamps live in the host's clock; a whole-record write from a fast device is bounded too.
  // Lower values pass, so Undo can still lower a clear.
  if (durableUpdates.acknowledgedAgentsByPaneKey !== undefined) {
    durableUpdates.acknowledgedAgentsByPaneKey = capActivityReadMarks(
      durableUpdates.acknowledgedAgentsByPaneKey,
      Date.now()
    )
  }
  if (durableUpdates.activityClearedAtByPaneKey !== undefined) {
    durableUpdates.activityClearedAtByPaneKey = capActivityReadMarks(
      durableUpdates.activityClearedAtByPaneKey,
      Date.now()
    )
  }
  const activeViewChanged = operations.setActiveView(activeView)
  if (Object.keys(durableUpdates).length === 0) {
    if (activeViewChanged) {
      operations.notifyUIChanged(options.originWebContentsId)
    }
    return
  }
  const existingUI = operations.state.ui
  const isNormalized = existingUI !== undefined && normalizedUIStates.has(existingUI)
  const currentUI = {
    ...getDefaultUIState(),
    ...stripMainOwnedTelemetryMarkerFromUI(existingUI)
  }
  const previousUI = {
    ...operations.getUI(),
    // Keep the legacy activeView for downgrade compatibility; the profile sidecar is authoritative.
    activeView: currentUI.activeView
  }
  const nextRightSidebarTab =
    sanitizedUpdates.rightSidebarTab !== undefined
      ? normalizeRightSidebarTab(sanitizedUpdates.rightSidebarTab)
      : normalizeRightSidebarTab(operations.state.ui?.rightSidebarTab)
  const nextRightSidebarExplorerView =
    sanitizedUpdates.rightSidebarExplorerView !== undefined
      ? normalizeRightSidebarExplorerView(
          sanitizedUpdates.rightSidebarExplorerView,
          nextRightSidebarTab
        )
      : sanitizedUpdates.rightSidebarTab === 'search'
        ? 'search'
        : normalizeRightSidebarExplorerView(
            operations.state.ui?.rightSidebarExplorerView,
            nextRightSidebarTab
          )
  const nextVisibleWorkspaceHostIds =
    sanitizedUpdates.visibleWorkspaceHostIds !== undefined
      ? normalizeVisibleExecutionHostIds(sanitizedUpdates.visibleWorkspaceHostIds)
      : isNormalized
        ? (existingUI.visibleWorkspaceHostIds ?? null)
        : normalizeVisibleExecutionHostIds(existingUI?.visibleWorkspaceHostIds)
  const nextUI = {
    ...currentUI,
    ...durableUpdates,
    workspaceCleanup:
      durableUpdates.workspaceCleanup !== undefined
        ? mergeWorkspaceCleanupUIState(currentUI.workspaceCleanup, durableUpdates.workspaceCleanup)
        : isNormalized
          ? existingUI.workspaceCleanup
          : mergeWorkspaceCleanupUIState(currentUI.workspaceCleanup, undefined),
    groupBy: durableUpdates.groupBy
      ? normalizeGroupBy(durableUpdates.groupBy)
      : normalizeGroupBy(existingUI?.groupBy),
    sortBy: durableUpdates.sortBy
      ? normalizeSortBy(durableUpdates.sortBy)
      : normalizeSortBy(existingUI?.sortBy),
    projectOrderBy: sanitizedUpdates.projectOrderBy
      ? normalizeProjectOrderBy(sanitizedUpdates.projectOrderBy)
      : normalizeProjectOrderBy(existingUI?.projectOrderBy),
    activeView: currentUI.activeView,
    rightSidebarTab: nextRightSidebarTab,
    rightSidebarExplorerView: nextRightSidebarExplorerView,
    worktreeCardProperties:
      sanitizedUpdates.worktreeCardProperties !== undefined
        ? normalizeWorktreeCardProperties(sanitizedUpdates.worktreeCardProperties)
        : isNormalized
          ? existingUI.worktreeCardProperties
          : normalizeWorktreeCardProperties(existingUI?.worktreeCardProperties),
    agentActivityDisplayMode:
      sanitizedUpdates.agentActivityDisplayMode !== undefined
        ? normalizeAgentActivityDisplayMode(sanitizedUpdates.agentActivityDisplayMode)
        : normalizeAgentActivityDisplayMode(existingUI?.agentActivityDisplayMode),
    workspaceStatuses:
      sanitizedUpdates.workspaceStatuses !== undefined
        ? normalizeWorkspaceStatuses(sanitizedUpdates.workspaceStatuses)
        : isNormalized
          ? existingUI.workspaceStatuses
          : normalizeWorkspaceStatuses(existingUI?.workspaceStatuses),
    workspaceBoardOpacity: clampWorkspaceBoardOpacity(
      sanitizedUpdates.workspaceBoardOpacity ?? operations.state.ui?.workspaceBoardOpacity
    ),
    workspaceBoardColumnWidth: clampWorkspaceBoardColumnWidth(
      sanitizedUpdates.workspaceBoardColumnWidth ?? operations.state.ui?.workspaceBoardColumnWidth
    ),
    // An explicit null is the double-click reset, so it must not fall back to the saved height.
    sidebarBotsHeight:
      normalizeSidebarBotsHeight(
        sanitizedUpdates.sidebarBotsHeight !== undefined
          ? sanitizedUpdates.sidebarBotsHeight
          : operations.state.ui?.sidebarBotsHeight
      ) ?? undefined,
    sidebarProjectsFirst:
      (sanitizedUpdates.sidebarProjectsFirst ?? operations.state.ui?.sidebarProjectsFirst) === true,
    syncTaskStatusFromWorkspaceBoard:
      sanitizedUpdates.syncTaskStatusFromWorkspaceBoard !== undefined
        ? sanitizedUpdates.syncTaskStatusFromWorkspaceBoard === true
        : operations.state.ui?.syncTaskStatusFromWorkspaceBoard === true,
    usagePercentageDisplay: normalizeUsagePercentageDisplay(
      sanitizedUpdates.usagePercentageDisplay ?? operations.state.ui?.usagePercentageDisplay
    ),
    statusBarUsageMode: normalizeStatusBarUsageMode(
      sanitizedUpdates.statusBarUsageMode ?? operations.state.ui?.statusBarUsageMode
    ),
    statusBarUsageFormat: normalizeStatusBarUsageFormat(
      sanitizedUpdates.statusBarUsageFormat ?? operations.state.ui?.statusBarUsageFormat
    ),
    markdownTocPanelWidth: clampMarkdownTocPanelWidth(
      sanitizedUpdates.markdownTocPanelWidth ?? operations.state.ui?.markdownTocPanelWidth
    ),
    combinedDiffFileTreeWidth: clampCombinedDiffFileTreeWidth(
      sanitizedUpdates.combinedDiffFileTreeWidth ?? operations.state.ui?.combinedDiffFileTreeWidth
    ),
    visibleWorkspaceHostIds: nextVisibleWorkspaceHostIds,
    // Paired clients may write only visible hosts; derive scope so all-hosts cannot override them.
    ...(sanitizedUpdates.visibleWorkspaceHostIds !== undefined &&
    sanitizedUpdates.workspaceHostScope === undefined
      ? {
          workspaceHostScope: workspaceHostScopeForVisibleHosts(
            nextVisibleWorkspaceHostIds,
            normalizeExecutionHostScope(currentUI.workspaceHostScope)
          )
        }
      : {}),
    agentsVisibleHostIds:
      sanitizedUpdates.agentsVisibleHostIds !== undefined
        ? normalizeVisibleExecutionHostIds(sanitizedUpdates.agentsVisibleHostIds)
        : isNormalized
          ? existingUI.agentsVisibleHostIds
          : normalizeVisibleExecutionHostIds(existingUI?.agentsVisibleHostIds),
    botsVisibleHostIds:
      sanitizedUpdates.botsVisibleHostIds !== undefined
        ? normalizeVisibleExecutionHostIds(sanitizedUpdates.botsVisibleHostIds)
        : isNormalized
          ? existingUI.botsVisibleHostIds
          : normalizeVisibleExecutionHostIds(existingUI?.botsVisibleHostIds),
    workspaceHostOrder:
      sanitizedUpdates.workspaceHostOrder !== undefined
        ? normalizeExecutionHostOrder(sanitizedUpdates.workspaceHostOrder)
        : isNormalized
          ? existingUI.workspaceHostOrder
          : normalizeExecutionHostOrder(existingUI?.workspaceHostOrder),
    manualRepoOrder:
      sanitizedUpdates.manualRepoOrder !== undefined
        ? normalizeManualRepoOrder(sanitizedUpdates.manualRepoOrder)
        : isNormalized
          ? existingUI.manualRepoOrder
          : normalizeManualRepoOrder(existingUI?.manualRepoOrder),
    browserDefaultZoomLevel: normalizeBrowserPageZoomLevel(
      sanitizedUpdates.browserDefaultZoomLevel ?? existingUI?.browserDefaultZoomLevel
    ),
    explorerDisplayRootByWorktree:
      sanitizedUpdates.explorerDisplayRootByWorktree !== undefined
        ? normalizeExplorerDisplayRootByWorktree(sanitizedUpdates.explorerDisplayRootByWorktree)
        : isNormalized
          ? existingUI.explorerDisplayRootByWorktree
          : normalizeExplorerDisplayRootByWorktree(existingUI?.explorerDisplayRootByWorktree),
    gitGraphFiltersByWorktree:
      sanitizedUpdates.gitGraphFiltersByWorktree !== undefined
        ? normalizeGitGraphFilters(sanitizedUpdates.gitGraphFiltersByWorktree)
        : existingUI?.gitGraphFiltersByWorktree,
    showDotfilesByWorktree:
      sanitizedUpdates.showDotfilesByWorktree !== undefined
        ? normalizeShowDotfilesByWorktree(sanitizedUpdates.showDotfilesByWorktree)
        : isNormalized
          ? existingUI.showDotfilesByWorktree
          : normalizeShowDotfilesByWorktree(existingUI?.showDotfilesByWorktree),
    notificationsMutedByWorktree:
      sanitizedUpdates.notificationsMutedByWorktree !== undefined
        ? normalizeNotificationsMutedByWorktree(sanitizedUpdates.notificationsMutedByWorktree)
        : isNormalized
          ? existingUI.notificationsMutedByWorktree
          : normalizeNotificationsMutedByWorktree(existingUI?.notificationsMutedByWorktree),
    // Union dismissals so stale clients cannot revive one-time tips.
    featureTipsSeenIds:
      sanitizedUpdates.featureTipsSeenIds !== undefined
        ? mergeFeatureTipSeenIds(
            existingUI?.featureTipsSeenIds,
            sanitizedUpdates.featureTipsSeenIds
          )
        : isNormalized
          ? existingUI.featureTipsSeenIds
          : normalizeFeatureTipIds(existingUI?.featureTipsSeenIds),
    // Union seen tours across stale renderer and paired-client snapshots.
    contextualToursSeenIds:
      sanitizedUpdates.contextualToursSeenIds !== undefined
        ? mergeContextualTourSeenIds(
            existingUI?.contextualToursSeenIds,
            sanitizedUpdates.contextualToursSeenIds
          )
        : isNormalized
          ? existingUI.contextualToursSeenIds
          : normalizeContextualTourIds(existingUI?.contextualToursSeenIds),
    // Merge runtime interactions so stale renderer saves cannot erase them.
    featureInteractions:
      sanitizedUpdates.featureInteractions !== undefined
        ? mergeFeatureInteractions(
            existingUI?.featureInteractions,
            sanitizedUpdates.featureInteractions
          )
        : isNormalized
          ? existingUI.featureInteractions
          : normalizeFeatureInteractions(existingUI?.featureInteractions)
  }
  // A sealed secret looks empty in memory; an explicit clear must still reach disk.
  if (!clearsProtectedSecret && persistedUIValuesEqual(previousUI, nextUI)) {
    if (activeViewChanged) {
      operations.notifyUIChanged(options.originWebContentsId)
    }
    return
  }
  normalizedUIStates.add(nextUI)
  operations.state.ui = nextUI
  operations.scheduleSave()
  operations.notifyUIChanged(options.originWebContentsId)
}
