import {
  DEFAULT_AGENTS_READ_FILTER,
  normalizeThreadReadFilter
} from '../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { applyDefaultOnStatusBarItems } from '../../../../shared/status-bar/status-bar-defaults'
import { withoutTeammateViewActivityMarkSeeds } from '../../../../shared/agent-status/activity-marks/activity-mark-seeds'
import { migrateExplorerDisplayRoots } from '../../../../shared/file-listing/file-explorer-display-root'
import { getWorktreeCardModeProperties } from '../../../../shared/worktree/row-display/card-properties'
import { normalizePersistedWorkspaceStatuses } from '../../../../shared/workspace/status/workspace-statuses'
import {
  normalizeRightSidebarExplorerView,
  normalizeRightSidebarTab,
  normalizeSortBy
} from '../../applying-settings/ui-selection-normalization'
import { stripMainOwnedTelemetryMarkerFromUI } from '../../applying-settings/ui-interaction-merge'
import { resolveSetupGuideSidebarDismissedOnLoad } from '../../applying-settings/onboarding-normalization'
import { migrateLoadedWorktreeCardProperties } from './migrate-loaded-worktree-card-properties'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { ONE_SHOT_MIGRATION_MARKERS } from './new-profile-cohort-seeds'
import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'
import {
  hasDamagedPreNormalizedUiState,
  PRE_NORMALIZED_UI_KEYS,
  salvageLoadedUiMap,
  sanitizeLoadedUiState
} from '#shared/desktop-settings/desktop-ui-update-schema'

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

/** Whether the raw view must be repaired on disk before defaults hide its legacy Search shape. */
function explorerViewNeedsSave(
  saved: unknown,
  normalized: PersistedState['ui']['rightSidebarExplorerView'],
  defaults: PersistedState
): boolean {
  return (saved === undefined ? defaults.ui.rightSidebarExplorerView : saved) !== normalized
}

function statusBarItemsDiffer(saved: unknown, migrated: readonly string[]): boolean {
  return (
    Array.isArray(saved) &&
    (migrated.length !== saved.length || migrated.some((x, i) => x !== saved[i]))
  )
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
    migrateLegacyDefaultStatusVisuals: ui?._workspaceStatusesDefaultVisualsMigrated !== true,
    onRepair: markNeedsSave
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
  const fallbackCardProperties = getWorktreeCardModeProperties(
    loadedCompactWorktreeCards ? 'Compact' : 'Default'
  )
  // Why here: a headless serve never runs the renderer, and its usage fetches read this list.
  const statusBarDefaultOn = applyDefaultOnStatusBarItems(ui)
  const statusBarItemsMigrated = statusBarItemsDiffer(ui?.statusBarItems, statusBarDefaultOn.items)
  const cleanedActivityMarkSeeds = withoutTeammateViewActivityMarkSeeds(ui?.activityMarkSeeds)
  if (
    ONE_SHOT_UI_STAMPS.some((stamp) => ui?.[stamp] !== true) ||
    typeof ui?.rightSidebarOpen !== 'boolean' ||
    migratedCardProps !== undefined ||
    explorerViewNeedsSave(ui.rightSidebarExplorerView, rightSidebarExplorerView, defaults) ||
    (ui.setupGuideSidebarDismissed !== setupGuideSidebarDismissed &&
      (setupGuideSidebarDismissed || ui.setupGuideSidebarDismissed !== undefined)) ||
    statusBarDefaultOn.needsSave ||
    ui._codebuddyStatusBarWasVisible !== statusBarDefaultOn.items.includes('codebuddy') ||
    statusBarItemsMigrated ||
    cleanedActivityMarkSeeds !== ui.activityMarkSeeds ||
    (ui !== undefined && Object.hasOwn(ui, 'featureInteractionTelemetryBuckets')) ||
    hasDamagedPreNormalizedUiState(ui)
  ) {
    markNeedsSave()
  }
  const salvageMap = <K extends Parameters<typeof salvageLoadedUiMap>[0]>(k: K) =>
    salvageLoadedUiMap(k, ui?.[k], markNeedsSave)
  const normalized: PersistedState['ui'] = {
    ...defaults.ui,
    worktreeCardProperties: fallbackCardProperties,
    ...stripMainOwnedTelemetryMarkerFromUI(ui),
    ...(cleanedActivityMarkSeeds !== ui?.activityMarkSeeds && cleanedActivityMarkSeeds
      ? { activityMarkSeeds: [...cleanedActivityMarkSeeds] }
      : {}),
    rightSidebarOpen: resolveRightSidebarOpen(parsed, defaults),
    rightSidebarTab: normalizeRightSidebarTab(ui?.rightSidebarTab),
    rightSidebarExplorerView,
    setupGuideSidebarDismissed,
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
    explorerDisplayRootByWorktree:
      ui?._explorerDisplayRootMigrated === true
        ? salvageMap('explorerDisplayRootByWorktree')
        : migrateExplorerDisplayRoots(
            ui?.explorerDisplayRootByWorktree,
            false,
            parsed.worktreeMeta ?? {}
          ),
    gitGraphFiltersByWorktree: salvageMap('gitGraphFiltersByWorktree'),
    showDotfilesByWorktree: salvageMap('showDotfilesByWorktree'),
    notificationsMutedByWorktree: salvageMap('notificationsMutedByWorktree'),
    workspaceStatuses,
    _workspaceStatusesDefaultOrderMigrated: true,
    _workspaceStatusesReorderedDefaultRepaired: true,
    _workspaceStatusesDefaultWorkflowMigrated: true,
    _workspaceStatusesDefaultVisualsMigrated: true,
    ...(migratedCardProps !== undefined ? { worktreeCardProperties: migratedCardProps } : {}),
    // Keep the old marker for rollback builds; the new marker gates migration.
    _inlineAgentsDefaultedForExperiment: true,
    ...ONE_SHOT_MIGRATION_MARKERS.ui,
    _codebuddyStatusBarWasVisible: statusBarDefaultOn.items.includes('codebuddy'),
    ...(statusBarDefaultOn.needsSave
      ? { statusBarItems: statusBarDefaultOn.items, ...statusBarDefaultOn.flags }
      : statusBarItemsMigrated
        ? { statusBarItems: statusBarDefaultOn.items }
        : {})
  }
  const sanitized = sanitizeLoadedUiState(
    normalized,
    { ...defaults.ui, worktreeCardProperties: fallbackCardProperties },
    PRE_NORMALIZED_UI_KEYS
  )
  if (sanitized.repaired) {
    markNeedsSave()
  }
  return sanitized.ui
}
