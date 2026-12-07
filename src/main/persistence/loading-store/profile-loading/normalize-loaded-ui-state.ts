import { applyDefaultOnStatusBarItems } from '../../../../shared/status-bar/status-bar-defaults'
import { withoutTeammateViewActivityMarkSeeds } from '../../../../shared/agent-status/activity-marks/activity-mark-seeds'
import { normalizeGitGraphFilters } from '../../../../shared/git/history/git-graph-filters'
import { resolveStatusBarCompactChangeNoticeDismissed } from '../../../../shared/status-bar/status-bar-compact-change-notice'
import { migrateExplorerDisplayRoots } from '../../../../shared/file-listing/file-explorer-display-root'
import '../../../../shared/orca-profiles/constants'
import {
  getWorktreeCardModeProperties,
  isCurrentCompactWorktreeCardProperties,
  isDefaultedCompactWorktreeCardProperties,
  normalizeWorktreeCardProperties
} from '../../../../shared/worktree/row-display/card-properties'
import { isExistingPersistedProfile } from '../../../../shared/sidebar-list/sections/project-order-manual-default-notice'
import { resolveUsagePercentageDisplayChangeNoticeDismissed } from '../../../../shared/status-bar/usage-percentage-display-change-notice'
import { normalizePersistedWorkspaceStatuses } from '../../../../shared/workspace/status/workspace-statuses'
import { normalizeVisibleExecutionHostIds } from '../../../../shared/execution-host/execution-host'
import { getFewestMachinesInHostIds } from '../../../../shared/workspace-view/workspace-host-visibility'
import {
  normalizeNotificationsMutedByWorktree,
  normalizeRightSidebarExplorerView,
  normalizeRightSidebarTab,
  normalizeShowDotfilesByWorktree,
  normalizeSortBy
} from '../../applying-settings/ui-selection-normalization'
import { stripMainOwnedTelemetryMarkerFromUI } from '../../applying-settings/ui-interaction-merge'
import {
  readDeprecatedExperimentFlag,
  resolveSetupGuideSidebarDismissedOnLoad
} from '../../applying-settings/onboarding-normalization'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { ONE_SHOT_MIGRATION_MARKERS } from './new-profile-cohort-seeds'
import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'

export function normalizeLoadedUiState(
  parsed: PersistedState,
  defaults: PersistedState,
  normalizedOnboarding: OnboardingState,
  loadedCompactWorktreeCards: boolean,
  osc52ClipboardNoticePending: boolean,
  markNeedsSave: () => void
): PersistedState['ui'] {
  const explorerDisplayRootByWorktree = migrateExplorerDisplayRoots(
    parsed.ui?.explorerDisplayRootByWorktree,
    parsed.ui?._explorerDisplayRootMigrated === true,
    parsed.worktreeMeta ?? {}
  )
  if (parsed.ui?._explorerDisplayRootMigrated !== true) {
    markNeedsSave()
  }
  const rawSort = parsed.ui?.sortBy
  const sort = normalizeSortBy(rawSort)
  const migrate = !parsed.ui?._sortBySmartMigrated && rawSort === 'recent'
  const rightSidebarOpen =
    typeof parsed.ui?.rightSidebarOpen === 'boolean'
      ? parsed.ui.rightSidebarOpen
      : typeof parsed.settings?.rightSidebarOpenByDefault === 'boolean'
        ? parsed.settings.rightSidebarOpenByDefault
        : defaults.ui.rightSidebarOpen
  if (typeof parsed.ui?.rightSidebarOpen !== 'boolean') {
    markNeedsSave()
  }
  const workspaceStatusesDefaultOrderMigrated =
    parsed.ui?._workspaceStatusesDefaultOrderMigrated === true
  // Repair only the exact former status order, once; preserve user reorders.
  const workspaceStatusesReorderedDefaultRepaired =
    parsed.ui?._workspaceStatusesReorderedDefaultRepaired === true
  // Preserve customized labels, colors, icons and ordering.
  const workspaceStatusesDefaultWorkflowMigrated =
    parsed.ui?._workspaceStatusesDefaultWorkflowMigrated === true
  // Separate the visual migration guard so later choices of legacy visuals survive.
  const workspaceStatusesDefaultVisualsMigrated =
    parsed.ui?._workspaceStatusesDefaultVisualsMigrated === true
  const workspaceStatuses = normalizePersistedWorkspaceStatuses(parsed.ui?.workspaceStatuses, {
    migrateDefaultWorkflowStatuses: !workspaceStatusesDefaultWorkflowMigrated,
    repairReorderedDefaultStatuses: !workspaceStatusesReorderedDefaultRepaired,
    migrateLegacyDefaultStatusVisuals: !workspaceStatusesDefaultVisualsMigrated
  })
  if (
    !workspaceStatusesDefaultOrderMigrated ||
    !workspaceStatusesReorderedDefaultRepaired ||
    !workspaceStatusesDefaultWorkflowMigrated ||
    !workspaceStatusesDefaultVisualsMigrated
  ) {
    markNeedsSave()
  }
  const rawCardProps = parsed.ui?.worktreeCardProperties
  const inlineAgentsMigrated = parsed.ui?._inlineAgentsDefaultedForAllUsers === true
  const expandedCardPropsMigrated = parsed.ui?._expandedWorktreeCardPropertiesDefaulted === true
  const jiraIssueCardPropDefaulted = parsed.ui?._jiraIssueWorktreeCardPropertyDefaulted === true
  const hostCardPropDefaulted = parsed.ui?._hostWorktreeCardPropertyDefaulted === true
  const hadExperimentOn = readDeprecatedExperimentFlag(parsed)
  const deliberateUncheck =
    hadExperimentOn && Array.isArray(rawCardProps) && !rawCardProps.includes('inline-agents')
  const needsInlineAgentsMigration =
    !inlineAgentsMigrated &&
    !deliberateUncheck &&
    Array.isArray(rawCardProps) &&
    !rawCardProps.includes('inline-agents')
  const hasDefaultedCompactPreset =
    loadedCompactWorktreeCards &&
    parsed.ui?._worktreeCardModeDefaulted === true &&
    isDefaultedCompactWorktreeCardProperties(rawCardProps)
  const migratedCardProps = (() => {
    if (!Array.isArray(rawCardProps)) {
      return undefined
    }
    if (hasDefaultedCompactPreset) {
      // Only legacy presets need rewriting; returning a current one would save on every load.
      return isCurrentCompactWorktreeCardProperties(rawCardProps)
        ? undefined
        : getWorktreeCardModeProperties('Compact')
    }
    const candidate = needsInlineAgentsMigration
      ? [...rawCardProps, 'inline-agents' as const]
      : rawCardProps
    const expandedCandidate = (() => {
      if (expandedCardPropsMigrated) {
        return candidate
      }
      const next = [...candidate]
      // Preserve cards formerly coupled to issue visibility or always shown.
      if (candidate.includes('issue') && !candidate.includes('linear-issue')) {
        next.push('linear-issue' as const)
      }
      if (!candidate.includes('ports')) {
        next.push('ports' as const)
      }
      return next
    })()
    // Jira arrived after the expansion migration, so it needs a separate backfill guard.
    const jiraCandidate =
      jiraIssueCardPropDefaulted || expandedCandidate.includes('jira-issue')
        ? expandedCandidate
        : [...expandedCandidate, 'jira-issue' as const]
    // Preserve the formerly unconditional host pill once when making it configurable.
    const hostCandidate =
      hostCardPropDefaulted || jiraCandidate.includes('host')
        ? jiraCandidate
        : [...jiraCandidate, 'host' as const]
    const normalized = normalizeWorktreeCardProperties(hostCandidate)
    const changed =
      normalized.length !== rawCardProps.length ||
      normalized.some((property, index) => property !== rawCardProps[index])
    return changed ? normalized : undefined
  })()
  if (
    migratedCardProps !== undefined ||
    !inlineAgentsMigrated ||
    !expandedCardPropsMigrated ||
    !jiraIssueCardPropDefaulted ||
    !hostCardPropDefaulted
  ) {
    markNeedsSave()
  }
  const rawExplorerView = parsed.ui?.rightSidebarExplorerView
  const rightSidebarExplorerView = normalizeRightSidebarExplorerView(
    rawExplorerView,
    parsed.ui?.rightSidebarTab
  )
  // Persist raw legacy Search-view repair before defaults hide its original shape.
  if (
    rawExplorerView === undefined
      ? rightSidebarExplorerView !== defaults.ui.rightSidebarExplorerView
      : rawExplorerView !== rightSidebarExplorerView
  ) {
    markNeedsSave()
  }
  const setupGuideSidebarDismissed = resolveSetupGuideSidebarDismissedOnLoad(
    parsed.ui?.setupGuideSidebarDismissed,
    normalizedOnboarding
  )
  if (
    parsed.ui?.setupGuideSidebarDismissed !== setupGuideSidebarDismissed &&
    (setupGuideSidebarDismissed || parsed.ui?.setupGuideSidebarDismissed !== undefined)
  ) {
    markNeedsSave()
  }
  const isExistingProfile = isExistingPersistedProfile({
    repoCount: parsed.repos?.length ?? 0,
    onboardingClosedAt: normalizedOnboarding.closedAt,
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
  if (parsed.ui?.statusBarCompactChangeNoticeDismissed !== statusBarCompactChangeNoticeDismissed) {
    markNeedsSave()
  }
  const automaticAccountSwitchNoticeDismissed =
    typeof parsed.ui?.automaticAccountSwitchNoticeDismissed === 'boolean'
      ? parsed.ui.automaticAccountSwitchNoticeDismissed
      : !isExistingProfile
  if (parsed.ui?.automaticAccountSwitchNoticeDismissed !== automaticAccountSwitchNoticeDismissed) {
    markNeedsSave()
  }
  // Compact rollout notice supersedes the percentage notice.
  const usagePercentageDisplayChangeNoticeDismissed =
    percentageNoticeDismissed || !statusBarCompactChangeNoticeDismissed
  if (
    parsed.ui?.usagePercentageDisplayChangeNoticeDismissed !==
    usagePercentageDisplayChangeNoticeDismissed
  ) {
    markNeedsSave()
  }
  // Why here: a headless serve never runs the renderer, and its usage fetches read this list.
  const statusBarDefaultOn = applyDefaultOnStatusBarItems(parsed.ui)
  if (statusBarDefaultOn.needsSave) {
    markNeedsSave()
  }
  const cleanedActivityMarkSeeds = withoutTeammateViewActivityMarkSeeds(
    parsed.ui?.activityMarkSeeds
  )
  if (cleanedActivityMarkSeeds !== parsed.ui?.activityMarkSeeds) {
    markNeedsSave()
  }
  return {
    ...defaults.ui,
    worktreeCardProperties: getWorktreeCardModeProperties(
      loadedCompactWorktreeCards ? 'Compact' : 'Default'
    ),
    ...stripMainOwnedTelemetryMarkerFromUI(parsed.ui),
    ...(cleanedActivityMarkSeeds !== parsed.ui?.activityMarkSeeds && cleanedActivityMarkSeeds
      ? { activityMarkSeeds: [...cleanedActivityMarkSeeds] }
      : {}),
    // The retired Appearance setting seeds chrome only without an explicit preference.
    rightSidebarOpen,
    rightSidebarTab: normalizeRightSidebarTab(parsed.ui?.rightSidebarTab),
    rightSidebarExplorerView,
    setupGuideSidebarDismissed,
    usagePercentageDisplayChangeNoticeDismissed,
    statusBarCompactChangeNoticeDismissed,
    automaticAccountSwitchNoticeDismissed,
    setupGuideBrowserMilestoneMigrated:
      typeof parsed.ui?.setupGuideBrowserMilestoneMigrated === 'boolean'
        ? parsed.ui.setupGuideBrowserMilestoneMigrated
        : false,
    setupGuideBrowserMilestoneLegacyComplete:
      parsed.ui?.setupGuideBrowserMilestoneLegacyComplete === true,
    // Persist pending notices before windows exist so a crash cannot discard them.
    osc52ClipboardDefaultOnNoticePending: osc52ClipboardNoticePending,
    sortBy: migrate ? ('smart' as const) : sort,
    _explorerDisplayRootMigrated: true,
    explorerDisplayRootByWorktree,
    gitGraphFiltersByWorktree: normalizeGitGraphFilters(parsed.ui?.gitGraphFiltersByWorktree),
    showDotfilesByWorktree: normalizeShowDotfilesByWorktree(parsed.ui?.showDotfilesByWorktree),
    notificationsMutedByWorktree: normalizeNotificationsMutedByWorktree(
      parsed.ui?.notificationsMutedByWorktree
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
      : {})
  }
}

// A filter of 2+ machines used to draw host sections; Group by Host keeps them once, and groupBy stays for rollback.
export function migrateGroupByHostFromHostFilterAtLoad(state: PersistedState): PersistedState {
  if (state.ui._groupByHostFromHostFilterMigrated === true) {
    return state
  }
  const convert =
    getFewestMachinesInHostIds(
      normalizeVisibleExecutionHostIds(state.ui.visibleWorkspaceHostIds) ?? []
    ) >= 2
  return {
    ...state,
    ui: {
      ...state.ui,
      ...(convert ? { groupByHost: true } : {}),
      _groupByHostFromHostFilterMigrated: true
    }
  }
}
