import type { HostUiReply } from '#shared/rpc-contract/client-ui/client-ui-rpc-results'
import {
  DEFAULT_AGENTS_READ_FILTER,
  normalizeThreadReadFilter
} from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { normalizeAgentActivityDisplayMode } from '../../../../../shared/agent-status/presentation/agent-activity-display-mode'
import {
  normalizeWorktreeCardProperties,
  getWorktreeCardModeProperties
} from '../../../../../shared/worktree/row-display/card-properties'
import {
  normalizeContextualTourIds,
  type ContextualTourId
} from '../../../../../shared/feature-education/contextual-tours/contextual-tours'

import {
  normalizeFeatureInteractions,
  type FeatureInteractionState
} from '../../../../../shared/feature-education/interactions/feature-interactions'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import type { PairingLocalUiField } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { normalizeStatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import {
  reconcileQoderStatusBarItemChoice,
  reconcileQoderUsageFormatChoice
} from '#shared/status-bar/qoder-status-bar-preferences'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { mergeWorkspaceCleanupUIState } from '../../../../../shared/workspace-cleanup/workspace-cleanup-ui-state'
import { getDefaultUIState } from '../../../../../shared/orca-profiles/constants'
import { pinnedBotUiState } from './paired-bot-ui-state'
import { getStoredSettings } from './web-preferences-store'
import { UI_STORAGE_KEY, readJson } from '../web-storage'

export function mergeWebUIState(
  base: PersistedUIState,
  updates: Partial<PersistedUIState>,
  options?: { explicitQoderStatusBarChoice?: boolean }
): PersistedUIState {
  const { featureInteractionTelemetryBuckets: _reserved, ...safeUpdates } =
    updates as Partial<PersistedUIState> & {
      featureInteractionTelemetryBuckets?: unknown
    }
  void _reserved
  const merged: PersistedUIState = {
    ...base,
    ...safeUpdates,
    workspaceCleanup: mergeWorkspaceCleanupUIState(
      base.workspaceCleanup,
      safeUpdates.workspaceCleanup
    ),
    worktreeCardProperties: normalizeWorktreeCardProperties(
      safeUpdates.worktreeCardProperties ?? base.worktreeCardProperties
    ),
    _worktreeCardModeDefaulted:
      safeUpdates._worktreeCardModeDefaulted ?? base._worktreeCardModeDefaulted,
    agentActivityDisplayMode: normalizeAgentActivityDisplayMode(
      safeUpdates.agentActivityDisplayMode ?? base.agentActivityDisplayMode
    ),
    usagePercentageDisplay: normalizeUsagePercentageDisplay(
      safeUpdates.usagePercentageDisplay ?? base.usagePercentageDisplay
    ),
    statusBarUsageMode: normalizeStatusBarUsageMode(
      safeUpdates.statusBarUsageMode ?? base.statusBarUsageMode
    ),
    statusBarUsageFormat: normalizeStatusBarUsageFormat(
      safeUpdates.statusBarUsageFormat ?? base.statusBarUsageFormat
    )
  }
  let itemPreference = merged._qoderStatusBarItemPreference
  let usageFormatBackup = merged._qoderStatusBarUsageFormatBackup
  if (options?.explicitQoderStatusBarChoice) {
    if (safeUpdates.statusBarItems !== undefined) {
      itemPreference = safeUpdates.statusBarItems.includes('qoder')
    }
    if (safeUpdates.statusBarUsageFormat !== undefined) {
      usageFormatBackup = normalizeStatusBarUsageFormat(safeUpdates.statusBarUsageFormat).byProvider
        ?.qoder
    }
  }
  const itemChoice = reconcileQoderStatusBarItemChoice(merged.statusBarItems, itemPreference)
  const usageFormatChoice = reconcileQoderUsageFormatChoice(
    merged.statusBarUsageFormat,
    usageFormatBackup
  )
  const next: PersistedUIState = {
    ...merged,
    statusBarItems: itemChoice.items,
    _qoderStatusBarItemPreference: itemChoice.preference,
    statusBarUsageFormat: usageFormatChoice.format
  }
  if (usageFormatChoice.backup !== undefined) {
    next._qoderStatusBarUsageFormatBackup = usageFormatChoice.backup
  } else {
    delete next._qoderStatusBarUsageFormatBackup
  }
  return next
}

function resolveHostQoderBackups(
  local: PersistedUIState,
  incoming: PairedUiState
): { itemPreference?: boolean; formatBackup?: string } {
  const hostSupportsBackups = incoming._qoderStatusBarItemPreference !== undefined
  if (!hostSupportsBackups) {
    // Pre-Qoder hosts never return these fields, so this browser remains the only store of Qoder choices.
    return {
      itemPreference: local._qoderStatusBarItemPreference,
      formatBackup: local._qoderStatusBarUsageFormatBackup
    }
  }
  const incomingItemPreference = incoming._qoderStatusBarItemPreference
  const hostStrippedQoderItem =
    incomingItemPreference === true && !incoming.statusBarItems?.includes('qoder')
  const itemPreference = hostStrippedQoderItem
    ? (local._qoderStatusBarItemPreference ?? incomingItemPreference)
    : incomingItemPreference
  const incomingFormat = normalizeStatusBarUsageFormat(incoming.statusBarUsageFormat)
  const hostStrippedQoderFormat =
    typeof incoming._qoderStatusBarUsageFormatBackup === 'string' &&
    incomingFormat.byProvider?.qoder === undefined
  const formatBackup = hostStrippedQoderFormat
    ? local._qoderStatusBarUsageFormatBackup
    : typeof incoming._qoderStatusBarUsageFormatBackup === 'string'
      ? incoming._qoderStatusBarUsageFormatBackup
      : undefined
  return { itemPreference, formatBackup }
}

/** An older host's channel or tip may be gone here; it is still merged, and checked when the store reads it. */
export function mergeHostWebUIState(
  local: PersistedUIState,
  incoming: Omit<HostUiReply['ui'], 'releaseChannelOverride' | 'featureTipsSeenIds'>
): PersistedUIState {
  const {
    _qoderStatusBarItemPreference: _localQoderItemPreference,
    _qoderStatusBarUsageFormatBackup: _localQoderFormatBackup,
    ...localHostState
  } = local
  void _localQoderItemPreference
  void _localQoderFormatBackup
  const qoderBackups = resolveHostQoderBackups(local, incoming)
  const {
    _qoderStatusBarItemPreference: _incomingQoderItemPreference,
    _qoderStatusBarUsageFormatBackup: _incomingQoderFormatBackup,
    ...incomingHostState
  } = incoming
  void _incomingQoderItemPreference
  void _incomingQoderFormatBackup
  const hostBase: PersistedUIState = {
    ...localHostState,
    ...(qoderBackups.itemPreference !== undefined
      ? { _qoderStatusBarItemPreference: qoderBackups.itemPreference }
      : {}),
    ...(qoderBackups.formatBackup !== undefined
      ? { _qoderStatusBarUsageFormatBackup: qoderBackups.formatBackup }
      : {})
  }
  // All PersistedUIState members are optional; satisfies Record catches newly omitted keys that Pick would accept.
  const pinned = {
    automationHostFilter: local.automationHostFilter,
    hideWorkspacesFromOtherDevices: local.hideWorkspacesFromOtherDevices === true,
    hidePoppedOutWorkspaces: local.hidePoppedOutWorkspaces === true,
    manualRepoOrder: local.manualRepoOrder,
    workspaceHostOrder: local.workspaceHostOrder,
    sidebarOpen: local.sidebarOpen,
    uiZoomLevel: local.uiZoomLevel,
    nativeChatFontSize: undefined,
    activityBarPosition: local.activityBarPosition,
    activityBarOrder: local.activityBarOrder,
    activityBarBotOrder: local.activityBarBotOrder,
    activityBarHidden: local.activityBarHidden,
    showAgentModels: local.showAgentModels === true,
    agentsVisibleHostIds: local.agentsVisibleHostIds,
    agentsFilterRepoIds: local.agentsFilterRepoIds,
    agentsHideWorkspacesFromOtherDevices: local.agentsHideWorkspacesFromOtherDevices === true,
    agentsHideAutomationGeneratedWorkspaces: local.agentsHideAutomationGeneratedWorkspaces === true,
    agentsHideCliCreatedWorkspaces: local.agentsHideCliCreatedWorkspaces === true,
    ...pinnedBotUiState(local),
    agentsShowChildAgents: local.agentsShowChildAgents,
    agentsCompactMode: local.agentsCompactMode,
    agentsShowSearch: local.agentsShowSearch,
    agentsReadFilter: local.agentsReadFilter,
    _agentsReadFilterDefaultedToUnread: local._agentsReadFilterDefaultedToUnread,
    agentsGroupBy: local.agentsGroupBy,
    agentsCollapsedGroups: local.agentsCollapsedGroups,
    activityInboxStatusFilter: local.activityInboxStatusFilter,
    activityClearedAtByPaneKey: local.activityClearedAtByPaneKey,
    manuallyUnreadTurnsByPaneKey: local.manuallyUnreadTurnsByPaneKey,
    teammateActivityMarks: local.teammateActivityMarks,
    wslMovedSectionCollapsed: local.wslMovedSectionCollapsed,
    hiddenWslMovedProjectKeys: local.hiddenWslMovedProjectKeys,
    usageMachine: local.usageMachine
  } satisfies Record<PairingLocalUiField, unknown> & Partial<PersistedUIState>
  return {
    ...mergeWebUIState(hostBase, incomingHostState),
    ...pinned,
    // Old hosts omit these fields; cached false values must not misclassify them or make strict ui.set reject writes.
    statusBarCompactChangeNoticeDismissed: incoming.statusBarCompactChangeNoticeDismissed !== false,
    onboardingSettled: incoming.onboardingSettled !== false,
    localBaseRefSuggestionFirstSkipped: incoming.localBaseRefSuggestionFirstSkipped !== false
  }
}

export function mergeFeatureInteractionState(
  current: PersistedUIState['featureInteractions'],
  incoming: PersistedUIState['featureInteractions']
): FeatureInteractionState {
  const currentNormalized = normalizeFeatureInteractions(current)
  const incomingNormalized = normalizeFeatureInteractions(incoming)
  const merged: FeatureInteractionState = { ...currentNormalized }
  for (const [id, incomingRecord] of Object.entries(incomingNormalized)) {
    const featureId = id as FeatureInteractionId
    const currentRecord = currentNormalized[featureId]
    merged[featureId] = currentRecord
      ? {
          firstInteractedAt: Math.min(
            currentRecord.firstInteractedAt,
            incomingRecord.firstInteractedAt
          ),
          interactionCount: Math.max(
            currentRecord.interactionCount,
            incomingRecord.interactionCount
          )
        }
      : incomingRecord
  }
  return merged
}

export function mergeContextualTourSeenIds(
  current: PersistedUIState['contextualToursSeenIds'],
  incoming: PersistedUIState['contextualToursSeenIds']
): ContextualTourId[] {
  const merged = new Set<ContextualTourId>(normalizeContextualTourIds(current))
  for (const id of normalizeContextualTourIds(incoming)) {
    merged.add(id)
  }
  return [...merged]
}

export function mergeOsc52ClipboardNoticePending(
  current: PersistedUIState,
  incoming: HostUiReply['ui']
): boolean {
  return (
    current.osc52ClipboardDefaultOnNoticePending === true ||
    incoming.osc52ClipboardDefaultOnNoticePending === true
  )
}

type ProjectLocalWebUIState = (stored: Partial<PersistedUIState>) => PersistedUIState

export function readLocalWebUIState(): PersistedUIState
export function readLocalWebUIState<T>(read: (project: ProjectLocalWebUIState) => T): T
export function readLocalWebUIState<T>(
  read?: (project: ProjectLocalWebUIState) => T
): PersistedUIState | T {
  const defaults = getDefaultUIState()
  // Settings migration can arm OSC 52’s UI notice before the UI read.
  const storedSettings = getStoredSettings()
  const base = {
    ...defaults,
    worktreeCardProperties: getWorktreeCardModeProperties(
      storedSettings.compactWorktreeCards ? 'Compact' : 'Default'
    )
  }
  const project: ProjectLocalWebUIState = (stored) => {
    const migrated = stored._agentsReadFilterDefaultedToUnread === true
    return mergeWebUIState(base, {
      ...stored,
      agentsReadFilter: migrated
        ? normalizeThreadReadFilter(stored.agentsReadFilter)
        : DEFAULT_AGENTS_READ_FILTER,
      _agentsReadFilterDefaultedToUnread: true,
      rightSidebarOpen:
        typeof stored.rightSidebarOpen === 'boolean'
          ? stored.rightSidebarOpen
          : storedSettings.rightSidebarOpenByDefault
    })
  }
  return read ? read(project) : project(readJson<Partial<PersistedUIState>>(UI_STORAGE_KEY, {}))
}
