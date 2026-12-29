import {
  DEFAULT_AGENTS_READ_FILTER,
  normalizeThreadReadFilter
} from '../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { applyDefaultOnStatusBarItems } from '../../../../shared/status-bar/status-bar-defaults'
import { reconcileQoderUsageFormatChoice } from '#shared/status-bar/qoder-status-bar-preferences'
import { withoutTeammateViewActivityMarkSeeds } from '../../../../shared/agent-status/activity-marks/activity-mark-seeds'
import { normalizeGitGraphFilters } from '../../../../shared/git/history/git-graph-filters'
import { resolveStatusBarCompactChangeNoticeDismissed } from '../../../../shared/status-bar/status-bar-compact-change-notice'
import { migrateExplorerDisplayRoots } from '../../../../shared/file-listing/file-explorer-display-root'
import { getWorktreeCardModeProperties } from '../../../../shared/worktree/row-display/card-properties'
import { isExistingPersistedProfile } from '../../../../shared/sidebar-list/sections/project-order-manual-default-notice'
import { resolveUsagePercentageDisplayChangeNoticeDismissed } from '../../../../shared/status-bar/usage-percentage-display-change-notice'
import { normalizePersistedWorkspaceStatuses } from '../../../../shared/workspace/status/workspace-statuses'
import {
  normalizeNotificationsMutedByWorktree,
  normalizeRightSidebarExplorerView,
  normalizeRightSidebarTab,
  normalizeShowDotfilesByWorktree,
  normalizeSortBy
} from '../../applying-settings/ui-selection-normalization'
import { stripMainOwnedTelemetryMarkerFromUI } from '../../applying-settings/ui-interaction-merge'
import { resolveSetupGuideSidebarDismissedOnLoad } from '../../applying-settings/onboarding-normalization'
import { migrateLoadedWorktreeCardProperties } from './migrate-loaded-worktree-card-properties'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { ONE_SHOT_MIGRATION_MARKERS } from './new-profile-cohort-seeds'
import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'

/** Stamps of migrations that run once; a profile missing any of them is saved with it set. */
const ONE_SHOT_UI_STAMPS = [
  '_agentsReadFilterDefaultedToUnread',
  '_explorerDisplayRootMigrated',
  '_workspaceStatusesDefaultOrderMigrated',
  '_workspaceStatusesReorderedDefaultRepaired',
  '_workspaceStatusesDefaultWorkflowMigrated',
  '_workspaceStatusesDefaultVisualsMigrated',
  '_inlineAgentsDefaultedForAllUsers',
  '_expandedWorktreeCardPropertiesDefaulted',
  '_jiraIssueWorktreeCardPropertyDefaulted',
  '_hostWorktreeCardPropertyDefaulted'
] as const satisfies readonly (keyof PersistedState['ui'])[]

/** The retired Appearance setting seeds chrome only without an explicit preference. */
function resolveRightSidebarOpen(parsed: PersistedState, defaults: PersistedState): boolean {
  if (typeof parsed.ui?.rightSidebarOpen === 'boolean') {
    return parsed.ui.rightSidebarOpen
  }
  return typeof parsed.settings?.rightSidebarOpenByDefault === 'boolean'
    ? parsed.settings.rightSidebarOpenByDefault
    : defaults.ui.rightSidebarOpen
}

function resolveUsageDisplayNotices(parsed: PersistedState, onboarding: OnboardingState) {
  const isExistingProfile = isExistingPersistedProfile({
    repoCount: parsed.repos?.length ?? 0,
    onboardingClosedAt: onboarding.closedAt,
    ui: parsed.ui
  })
  // Only upgraded profiles on the new default need the usage-display notice.
  const percentageNoticeDismissed = resolveUsagePercentageDisplayChangeNoticeDismissed({
    rawDismissed: parsed.ui?.usagePercentageDisplayChangeNoticeDismissed,
    rawUsagePercentageDisplay: parsed.ui?.usagePercentageDisplay,
    isExistingProfile
  })
  const statusBarCompactChangeNoticeDismissed = resolveStatusBarCompactChangeNoticeDismissed({
    rawDismissed: parsed.ui?.statusBarCompactChangeNoticeDismissed,
    rawUsageMode: parsed.ui?.statusBarUsageMode,
    isExistingProfile
  })
  return {
    // Compact rollout notice supersedes the percentage notice.
    usagePercentageDisplayChangeNoticeDismissed:
      percentageNoticeDismissed || !statusBarCompactChangeNoticeDismissed,
    statusBarCompactChangeNoticeDismissed
  }
}

/** Whether the raw view must be repaired on disk before defaults hide its legacy Search shape. */
function explorerViewNeedsSave(
  saved: unknown,
  normalized: PersistedState['ui']['rightSidebarExplorerView'],
  defaults: PersistedState
): boolean {
  return (saved === undefined ? defaults.ui.rightSidebarExplorerView : saved) !== normalized
}

export function normalizeLoadedUiState(
  parsed: PersistedState,
  defaults: PersistedState,
  normalizedOnboarding: OnboardingState,
  loadedCompactWorktreeCards: boolean,
  osc52ClipboardNoticePending: boolean,
  markNeedsSave: () => void
): PersistedState['ui'] {
  const ui: PersistedState['ui'] | undefined = parsed.ui
  const migratesRecentSort = !ui?._sortBySmartMigrated && ui?.sortBy === 'recent'
  // Each repair runs once, so later reorders, custom labels and legacy visuals survive.
  const workspaceStatuses = normalizePersistedWorkspaceStatuses(ui?.workspaceStatuses, {
    migrateDefaultWorkflowStatuses: ui?._workspaceStatusesDefaultWorkflowMigrated !== true,
    repairReorderedDefaultStatuses: ui?._workspaceStatusesReorderedDefaultRepaired !== true,
    migrateLegacyDefaultStatusVisuals: ui?._workspaceStatusesDefaultVisualsMigrated !== true
  })
  const migratedCardProps = migrateLoadedWorktreeCardProperties(parsed, loadedCompactWorktreeCards)
  const rightSidebarExplorerView = normalizeRightSidebarExplorerView(
    ui?.rightSidebarExplorerView,
    ui?.rightSidebarTab
  )
  const setupGuideSidebarDismissed = resolveSetupGuideSidebarDismissedOnLoad(
    ui?.setupGuideSidebarDismissed,
    normalizedOnboarding
  )
  const usageDisplayNotices = resolveUsageDisplayNotices(parsed, normalizedOnboarding)
  // Why here: a headless serve never runs the renderer, and its usage fetches read this list.
  const statusBarDefaultOn = applyDefaultOnStatusBarItems(ui)
  const qoderUsageFormat = reconcileQoderUsageFormatChoice(
    ui?.statusBarUsageFormat,
    ui?._qoderStatusBarUsageFormatBackup
  )
  const persistedUi = stripMainOwnedTelemetryMarkerFromUI(ui)
  const {
    _qoderStatusBarItemPreference: _storedQoderItemPreference,
    _qoderStatusBarUsageFormatBackup: _storedQoderFormatBackup,
    ...persistedUiWithoutQoderBackups
  } = persistedUi
  void _storedQoderItemPreference
  void _storedQoderFormatBackup
  const cleanedActivityMarkSeeds = withoutTeammateViewActivityMarkSeeds(ui?.activityMarkSeeds)
  if (
    ONE_SHOT_UI_STAMPS.some((stamp) => ui?.[stamp] !== true) ||
    typeof ui?.rightSidebarOpen !== 'boolean' ||
    migratedCardProps !== undefined ||
    explorerViewNeedsSave(ui.rightSidebarExplorerView, rightSidebarExplorerView, defaults) ||
    (ui.setupGuideSidebarDismissed !== setupGuideSidebarDismissed &&
      (setupGuideSidebarDismissed || ui.setupGuideSidebarDismissed !== undefined)) ||
    ui.statusBarCompactChangeNoticeDismissed !==
      usageDisplayNotices.statusBarCompactChangeNoticeDismissed ||
    ui.usagePercentageDisplayChangeNoticeDismissed !==
      usageDisplayNotices.usagePercentageDisplayChangeNoticeDismissed ||
    statusBarDefaultOn.needsSave ||
    qoderUsageFormat.needsSave ||
    cleanedActivityMarkSeeds !== ui.activityMarkSeeds
  ) {
    markNeedsSave()
  }
  return {
    ...defaults.ui,
    worktreeCardProperties: getWorktreeCardModeProperties(
      loadedCompactWorktreeCards ? 'Compact' : 'Default'
    ),
    ...persistedUiWithoutQoderBackups,
    ...(cleanedActivityMarkSeeds !== ui?.activityMarkSeeds && cleanedActivityMarkSeeds
      ? { activityMarkSeeds: [...cleanedActivityMarkSeeds] }
      : {}),
    rightSidebarOpen: resolveRightSidebarOpen(parsed, defaults),
    rightSidebarTab: normalizeRightSidebarTab(ui?.rightSidebarTab),
    rightSidebarExplorerView,
    setupGuideSidebarDismissed,
    ...usageDisplayNotices,
    setupGuideBrowserMilestoneMigrated:
      typeof ui?.setupGuideBrowserMilestoneMigrated === 'boolean'
        ? ui.setupGuideBrowserMilestoneMigrated
        : false,
    setupGuideBrowserMilestoneLegacyComplete: ui?.setupGuideBrowserMilestoneLegacyComplete === true,
    // Persist pending notices before windows exist so a crash cannot discard them.
    osc52ClipboardDefaultOnNoticePending: osc52ClipboardNoticePending,
    sortBy: migratesRecentSort ? ('smart' as const) : normalizeSortBy(ui?.sortBy),
    agentsReadFilter:
      ui?._agentsReadFilterDefaultedToUnread === true
        ? normalizeThreadReadFilter(ui?.agentsReadFilter)
        : DEFAULT_AGENTS_READ_FILTER,
    _explorerDisplayRootMigrated: true,
    explorerDisplayRootByWorktree: migrateExplorerDisplayRoots(
      ui?.explorerDisplayRootByWorktree,
      ui?._explorerDisplayRootMigrated === true,
      parsed.worktreeMeta ?? {}
    ),
    gitGraphFiltersByWorktree: normalizeGitGraphFilters(ui?.gitGraphFiltersByWorktree),
    showDotfilesByWorktree: normalizeShowDotfilesByWorktree(ui?.showDotfilesByWorktree),
    notificationsMutedByWorktree: normalizeNotificationsMutedByWorktree(
      ui?.notificationsMutedByWorktree
    ),
    workspaceStatuses,
    _workspaceStatusesDefaultOrderMigrated: true,
    _workspaceStatusesReorderedDefaultRepaired: true,
    _workspaceStatusesDefaultWorkflowMigrated: true,
    _workspaceStatusesDefaultVisualsMigrated: true,
    ...(migratedCardProps !== undefined ? { worktreeCardProperties: migratedCardProps } : {}),
    // Keep the old marker for rollback builds; the new marker gates migration.
    _inlineAgentsDefaultedForExperiment: true,
    ...ONE_SHOT_MIGRATION_MARKERS.ui,
    ...(statusBarDefaultOn.needsSave
      ? { statusBarItems: statusBarDefaultOn.items, ...statusBarDefaultOn.flags }
      : {}),
    _qoderStatusBarItemPreference: statusBarDefaultOn.qoderItemPreference,
    statusBarUsageFormat: qoderUsageFormat.format,
    ...(qoderUsageFormat.backup !== undefined
      ? { _qoderStatusBarUsageFormatBackup: qoderUsageFormat.backup }
      : {})
  }
}
