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
import { DEFAULT_ON_STATUS_BAR_FLAGS } from '../../../shared/status-bar/status-bar-defaults'
import {
  reconcileQoderStatusBarItemChoice,
  reconcileQoderUsageFormatChoice,
  type QoderUsageFormatChoice
} from '#shared/status-bar/qoder-status-bar-preferences'
import { normalizeStatusBarUsageMode } from '../../../shared/status-bar/status-bar-usage-mode'
import { normalizeUsageMachine } from '../../../shared/agent-usage/display/usage-machine'
import {
  normalizeStatusBarUsageFormat,
  type StatusBarUsageFormat
} from '../../../shared/status-bar/status-bar-usage-format'
import { clampMarkdownTocPanelWidth } from '../../../shared/editor/markdown/markdown-toc-panel-width'
import { normalizeSidebarBotsHeight } from '../../../shared/sidebar-bots-height'
import { normalizeSidebarThreadsPosition } from '../../../shared/sidebar-section-order'
import { clampCombinedDiffFileTreeWidth } from '../../../shared/source-control/diff/combined-diff-file-tree-width'
import {
  normalizeExecutionHostScope,
  normalizeVisibleExecutionHostIds,
  normalizeExecutionHostOrder
} from '../../../shared/execution-host/execution-host'
import { workspaceHostScopeForVisibleHosts } from '../../../shared/workspace-view/workspace-host-visibility'
import { normalizeManualRepoOrder } from '../../../shared/repository/manual-repo-order'
import { normalizeBrowserPageZoomLevel } from '../../../shared/browser/site-settings/browser-page-zoom'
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

export type UIUpdateOptions = {
  /** Older paired clients cannot represent Qoder choices, so their whole-field writes must preserve them. */
  clientSupportsQoderStatusBarChoice?: boolean
}

export type UIUpdateOperations = {
  state: PersistedState
  removeRetainedBlob: (
    slot: Parameters<ProtectedSecretPersistence['removeRetainedBlob']>[0]
  ) => void
  setActiveView: (activeView: PersistedState['ui']['activeView'] | undefined) => boolean
  getUI: () => PersistedState['ui']
  scheduleSave: () => void
  notifyUIChanged: () => void
}

function resolveUpdatedQoderUsageFormat(
  format: StatusBarUsageFormat,
  currentBackup: string | undefined,
  clientSupportsChoice: boolean
): QoderUsageFormatChoice {
  const incomingOverride = format.byProvider?.qoder
  if (clientSupportsChoice || incomingOverride !== undefined || currentBackup === undefined) {
    return { format, backup: incomingOverride, needsSave: false }
  }
  return {
    format: { ...format, byProvider: { ...format.byProvider, qoder: currentBackup } },
    backup: currentBackup,
    needsSave: false
  }
}

function resolveQoderStatusBarChoices(
  currentUI: PersistedState['ui'],
  updates: Partial<PersistedState['ui']>,
  clientSupportsChoice: boolean
): {
  statusBarItems: PersistedState['ui']['statusBarItems']
  itemPreference: PersistedState['ui']['_qoderStatusBarItemPreference']
  usageFormat: PersistedState['ui']['statusBarUsageFormat']
  formatBackup: PersistedState['ui']['_qoderStatusBarUsageFormatBackup']
} {
  const currentItemChoice = reconcileQoderStatusBarItemChoice(
    currentUI.statusBarItems,
    currentUI._qoderStatusBarItemPreference
  )
  const incomingItems = updates.statusBarItems
  const itemPreference =
    incomingItems === undefined
      ? currentUI._qoderStatusBarItemPreference
      : clientSupportsChoice
        ? incomingItems.includes('qoder')
        : currentItemChoice.preference
  const preserveQoderItem =
    !clientSupportsChoice &&
    incomingItems !== undefined &&
    itemPreference === true &&
    !incomingItems.includes('qoder')
  const itemChoice = reconcileQoderStatusBarItemChoice(
    preserveQoderItem ? [...incomingItems, 'qoder'] : (incomingItems ?? currentUI.statusBarItems),
    itemPreference
  )
  const currentFormatChoice = reconcileQoderUsageFormatChoice(
    currentUI.statusBarUsageFormat,
    currentUI._qoderStatusBarUsageFormatBackup
  )
  const formatChoice =
    updates.statusBarUsageFormat === undefined
      ? currentFormatChoice
      : resolveUpdatedQoderUsageFormat(
          normalizeStatusBarUsageFormat(updates.statusBarUsageFormat),
          currentFormatChoice.backup,
          clientSupportsChoice
        )
  return {
    statusBarItems: itemChoice.items,
    itemPreference,
    usageFormat: formatChoice.format,
    formatBackup: formatChoice.backup
  }
}

export function updatePersistedUI(
  operations: UIUpdateOperations,
  updates: Partial<PersistedState['ui']>,
  options?: UIUpdateOptions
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
      operations.notifyUIChanged()
    }
    return
  }
  const currentUI = {
    ...getDefaultUIState(),
    ...stripMainOwnedTelemetryMarkerFromUI(operations.state.ui)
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
  // getUI already normalized untouched collections for this comparison.
  const nextVisibleWorkspaceHostIds =
    sanitizedUpdates.visibleWorkspaceHostIds !== undefined
      ? normalizeVisibleExecutionHostIds(sanitizedUpdates.visibleWorkspaceHostIds)
      : (previousUI.visibleWorkspaceHostIds ?? null)
  const qoderStatusBarChoices = resolveQoderStatusBarChoices(
    currentUI,
    durableUpdates,
    options?.clientSupportsQoderStatusBarChoice !== false
  )
  const nextUI = {
    ...currentUI,
    ...durableUpdates,
    ...(durableUpdates.statusBarItems !== undefined ? DEFAULT_ON_STATUS_BAR_FLAGS : {}),
    workspaceCleanup: mergeWorkspaceCleanupUIState(
      currentUI.workspaceCleanup,
      durableUpdates.workspaceCleanup
    ),
    statusBarItems: qoderStatusBarChoices.statusBarItems,
    groupBy: durableUpdates.groupBy
      ? normalizeGroupBy(durableUpdates.groupBy)
      : normalizeGroupBy(operations.state.ui?.groupBy),
    sortBy: durableUpdates.sortBy
      ? normalizeSortBy(durableUpdates.sortBy)
      : normalizeSortBy(operations.state.ui?.sortBy),
    projectOrderBy: sanitizedUpdates.projectOrderBy
      ? normalizeProjectOrderBy(sanitizedUpdates.projectOrderBy)
      : normalizeProjectOrderBy(operations.state.ui?.projectOrderBy),
    activeView: currentUI.activeView,
    rightSidebarTab: nextRightSidebarTab,
    rightSidebarExplorerView: nextRightSidebarExplorerView,
    worktreeCardProperties:
      sanitizedUpdates.worktreeCardProperties !== undefined
        ? normalizeWorktreeCardProperties(sanitizedUpdates.worktreeCardProperties)
        : previousUI.worktreeCardProperties,
    agentActivityDisplayMode:
      sanitizedUpdates.agentActivityDisplayMode !== undefined
        ? normalizeAgentActivityDisplayMode(sanitizedUpdates.agentActivityDisplayMode)
        : normalizeAgentActivityDisplayMode(operations.state.ui?.agentActivityDisplayMode),
    workspaceStatuses:
      sanitizedUpdates.workspaceStatuses !== undefined
        ? normalizeWorkspaceStatuses(sanitizedUpdates.workspaceStatuses)
        : previousUI.workspaceStatuses,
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
    sidebarThreadsHeight:
      normalizeSidebarBotsHeight(
        sanitizedUpdates.sidebarThreadsHeight !== undefined
          ? sanitizedUpdates.sidebarThreadsHeight
          : operations.state.ui?.sidebarThreadsHeight
      ) ?? undefined,
    sidebarThreadsSizedWithoutProjects:
      (sanitizedUpdates.sidebarThreadsSizedWithoutProjects ??
        operations.state.ui?.sidebarThreadsSizedWithoutProjects) === true,
    sidebarProjectsFirst:
      (sanitizedUpdates.sidebarProjectsFirst ?? operations.state.ui?.sidebarProjectsFirst) === true,
    sidebarThreadsPosition: normalizeSidebarThreadsPosition(
      sanitizedUpdates.sidebarThreadsPosition ?? operations.state.ui?.sidebarThreadsPosition
    ),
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
    // An explicit null returns to following the workspace, so it must not fall back to the saved pick.
    usageMachine: normalizeUsageMachine(
      sanitizedUpdates.usageMachine !== undefined
        ? sanitizedUpdates.usageMachine
        : operations.state.ui?.usageMachine
    ),
    statusBarUsageFormat: qoderStatusBarChoices.usageFormat,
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
        : previousUI.agentsVisibleHostIds,
    botsVisibleHostIds:
      sanitizedUpdates.botsVisibleHostIds !== undefined
        ? normalizeVisibleExecutionHostIds(sanitizedUpdates.botsVisibleHostIds)
        : previousUI.botsVisibleHostIds,
    workspaceHostOrder:
      sanitizedUpdates.workspaceHostOrder !== undefined
        ? normalizeExecutionHostOrder(sanitizedUpdates.workspaceHostOrder)
        : previousUI.workspaceHostOrder,
    manualRepoOrder:
      sanitizedUpdates.manualRepoOrder !== undefined
        ? normalizeManualRepoOrder(sanitizedUpdates.manualRepoOrder)
        : previousUI.manualRepoOrder,
    browserDefaultZoomLevel: normalizeBrowserPageZoomLevel(
      sanitizedUpdates.browserDefaultZoomLevel ?? operations.state.ui?.browserDefaultZoomLevel
    ),
    explorerDisplayRootByWorktree:
      sanitizedUpdates.explorerDisplayRootByWorktree !== undefined
        ? normalizeExplorerDisplayRootByWorktree(sanitizedUpdates.explorerDisplayRootByWorktree)
        : previousUI.explorerDisplayRootByWorktree,
    gitGraphFiltersByWorktree:
      sanitizedUpdates.gitGraphFiltersByWorktree !== undefined
        ? normalizeGitGraphFilters(sanitizedUpdates.gitGraphFiltersByWorktree)
        : operations.state.ui?.gitGraphFiltersByWorktree,
    showDotfilesByWorktree:
      sanitizedUpdates.showDotfilesByWorktree !== undefined
        ? normalizeShowDotfilesByWorktree(sanitizedUpdates.showDotfilesByWorktree)
        : previousUI.showDotfilesByWorktree,
    notificationsMutedByWorktree:
      sanitizedUpdates.notificationsMutedByWorktree !== undefined
        ? normalizeNotificationsMutedByWorktree(sanitizedUpdates.notificationsMutedByWorktree)
        : previousUI.notificationsMutedByWorktree,
    // Union dismissals so stale clients cannot revive one-time tips.
    featureTipsSeenIds:
      sanitizedUpdates.featureTipsSeenIds !== undefined
        ? mergeFeatureTipSeenIds(
            operations.state.ui?.featureTipsSeenIds,
            sanitizedUpdates.featureTipsSeenIds
          )
        : previousUI.featureTipsSeenIds,
    // Union seen tours across stale renderer and paired-client snapshots.
    contextualToursSeenIds:
      sanitizedUpdates.contextualToursSeenIds !== undefined
        ? mergeContextualTourSeenIds(
            operations.state.ui?.contextualToursSeenIds,
            sanitizedUpdates.contextualToursSeenIds
          )
        : previousUI.contextualToursSeenIds,
    // Merge runtime interactions so stale renderer saves cannot erase them.
    featureInteractions:
      sanitizedUpdates.featureInteractions !== undefined
        ? mergeFeatureInteractions(
            operations.state.ui?.featureInteractions,
            sanitizedUpdates.featureInteractions
          )
        : previousUI.featureInteractions
  }
  delete nextUI._qoderStatusBarItemPreference
  if (qoderStatusBarChoices.itemPreference !== undefined) {
    nextUI._qoderStatusBarItemPreference = qoderStatusBarChoices.itemPreference
  }
  delete nextUI._qoderStatusBarUsageFormatBackup
  if (qoderStatusBarChoices.formatBackup !== undefined) {
    nextUI._qoderStatusBarUsageFormatBackup = qoderStatusBarChoices.formatBackup
  }
  // A sealed secret looks empty in memory; an explicit clear must still reach disk.
  if (!clearsProtectedSecret && persistedUIValuesEqual(previousUI, nextUI)) {
    if (activeViewChanged) {
      operations.notifyUIChanged()
    }
    return
  }
  operations.state.ui = nextUI
  operations.scheduleSave()
  operations.notifyUIChanged()
}
