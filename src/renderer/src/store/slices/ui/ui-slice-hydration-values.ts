import { readPaneKeyTimestampRecord } from '../../../../../shared/agent-session/view/pane-key-timestamp-record'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { TaskResumeState } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { FeatureInteractionState } from '../../../../../shared/feature-education/interactions/feature-interactions'
import type { ContextualTourId } from '../../../../../shared/feature-education/contextual-tours/contextual-tours'
import { normalizeFeatureInteractions } from '../../../../../shared/feature-education/interactions/feature-interactions'
import { normalizeContextualTourIds } from '../../../../../shared/feature-education/contextual-tours/contextual-tours'
import type { UISlice } from './ui-slice-contract'
import { isTaskViewPresetId } from '../../../../../shared/work-items/task-preset-query'
import type { AppState } from '../../types'
import { clampMarkdownTocPanelWidth } from '../../../../../shared/editor/markdown/markdown-toc-panel-width'
import { restoreTabSidePanelWidth } from '../../../../../shared/workspace-layout/tab-groups/tab-side-panel-width'
import { clampCombinedDiffFileTreeWidth } from '../../../../../shared/source-control/diff/combined-diff-file-tree-width'

const VALID_LINEAR_PRESETS = new Set<NonNullable<TaskResumeState['linearPreset']>>([
  'assigned',
  'created',
  'all',
  'completed'
])
const VALID_LINEAR_MODES = new Set<NonNullable<TaskResumeState['linearMode']>>([
  'issues',
  'projects',
  'views',
  'in-orca'
])
const VALID_JIRA_PRESETS = new Set<NonNullable<TaskResumeState['jiraPreset']>>([
  'assigned',
  'reported',
  'all',
  'done'
])

export function sanitizeTaskResumeState(value: unknown): TaskResumeState | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const input = value as Record<string, unknown>
  const next: TaskResumeState = {}
  if (input.githubMode === 'items' || input.githubMode === 'project') {
    next.githubMode = input.githubMode
  }
  if (input.githubItemsPreset === null) {
    next.githubItemsPreset = null
  } else if (isTaskViewPresetId(input.githubItemsPreset)) {
    next.githubItemsPreset = input.githubItemsPreset
  }
  if (typeof input.githubItemsQuery === 'string') {
    next.githubItemsQuery = input.githubItemsQuery
  }
  if (
    typeof input.linearPreset === 'string' &&
    VALID_LINEAR_PRESETS.has(input.linearPreset as NonNullable<TaskResumeState['linearPreset']>)
  ) {
    next.linearPreset = input.linearPreset as NonNullable<TaskResumeState['linearPreset']>
  }
  if (
    typeof input.linearMode === 'string' &&
    VALID_LINEAR_MODES.has(input.linearMode as NonNullable<TaskResumeState['linearMode']>)
  ) {
    next.linearMode = input.linearMode as NonNullable<TaskResumeState['linearMode']>
  }
  if (typeof input.linearQuery === 'string') {
    next.linearQuery = input.linearQuery
  }
  if (input.linearContext && typeof input.linearContext === 'object') {
    const context = input.linearContext as Record<string, unknown>
    if (
      (context.kind === 'project' || context.kind === 'view') &&
      typeof context.id === 'string' &&
      context.id.trim() &&
      typeof context.workspaceId === 'string' &&
      context.workspaceId.trim() &&
      context.workspaceId !== 'all'
    ) {
      next.linearContext = {
        kind: context.kind,
        id: context.id,
        workspaceId: context.workspaceId,
        model: context.model === 'issue' || context.model === 'project' ? context.model : undefined
      }
    }
  }
  if (
    typeof input.jiraPreset === 'string' &&
    VALID_JIRA_PRESETS.has(input.jiraPreset as NonNullable<TaskResumeState['jiraPreset']>)
  ) {
    next.jiraPreset = input.jiraPreset as NonNullable<TaskResumeState['jiraPreset']>
  }
  if (typeof input.jiraQuery === 'string') {
    next.jiraQuery = input.jiraQuery
  }
  return Object.keys(next).length > 0 ? next : undefined
}

export function mergeFeatureInteractionState(
  current: FeatureInteractionState,
  incoming: PersistedUIState['featureInteractions']
): FeatureInteractionState {
  const currentNormalized = normalizeFeatureInteractions(current)
  const incomingNormalized = normalizeFeatureInteractions(incoming)
  const merged: FeatureInteractionState = { ...currentNormalized }
  for (const [id, incomingRecord] of Object.entries(incomingNormalized)) {
    const currentRecord = currentNormalized[id as keyof FeatureInteractionState]
    merged[id as keyof FeatureInteractionState] = currentRecord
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
  current: readonly ContextualTourId[],
  incoming: PersistedUIState['contextualToursSeenIds']
): ContextualTourId[] {
  const merged = new Set<ContextualTourId>(normalizeContextualTourIds(current))
  for (const id of normalizeContextualTourIds(incoming)) {
    merged.add(id)
  }
  return [...merged]
}

/** One-shot notices: only an explicit true counts as seen or dismissed. */
export function hydrateOneShotNoticesSeen(
  ui: PersistedUIState
): Pick<
  UISlice,
  | 'usageEmptyStateDismissed'
  | 'codexTerminalServerIsolationNoticeSeen'
  | 'codexSharedSettingsNoticeSeen'
  | 'worktreeCardsIntroNoticeSeen'
  | 'worktreeCardsV2IntroNoticeSeen'
  | 'worktreeCardsMinimalDisplayIntroSeen'
  | 'claudeDiffPanelNoticeSeen'
> {
  return {
    // Default false so existing users still see the usage CTA.
    usageEmptyStateDismissed: ui.usageEmptyStateDismissed === true,
    codexTerminalServerIsolationNoticeSeen: ui.codexTerminalServerIsolationNoticeSeen === true,
    codexSharedSettingsNoticeSeen: ui.codexSharedSettingsNoticeSeen === true,
    worktreeCardsIntroNoticeSeen: ui.worktreeCardsIntroNoticeSeen === true,
    worktreeCardsV2IntroNoticeSeen: ui.worktreeCardsV2IntroNoticeSeen === true,
    worktreeCardsMinimalDisplayIntroSeen: ui.worktreeCardsMinimalDisplayIntroSeen === true,
    claudeDiffPanelNoticeSeen: ui.claudeDiffPanelNoticeSeen === true
  }
}

// Keep all valid input until verified aliases have had a chance to move.
export function hydrateAgentReadState(
  ui: PersistedUIState
): Pick<
  UISlice,
  'acknowledgedAgentsByPaneKey' | 'activityClearedAtByPaneKey' | 'manuallyUnreadTurnsByPaneKey'
> {
  return {
    acknowledgedAgentsByPaneKey: readPaneKeyTimestampRecord(ui.acknowledgedAgentsByPaneKey),
    activityClearedAtByPaneKey: readPaneKeyTimestampRecord(ui.activityClearedAtByPaneKey),
    manuallyUnreadTurnsByPaneKey: readPaneKeyTimestampRecord(ui.manuallyUnreadTurnsByPaneKey)
  }
}

type PanelWidths = Pick<
  AppState,
  'markdownTocPanelWidth' | 'tabSidePanelWidth' | 'combinedDiffFileTreeWidth'
>

export function hydratePanelWidths(ui: PersistedUIState, current: PanelWidths): PanelWidths {
  return {
    markdownTocPanelWidth: clampMarkdownTocPanelWidth(
      ui.markdownTocPanelWidth,
      undefined,
      current.markdownTocPanelWidth
    ),
    tabSidePanelWidth: restoreTabSidePanelWidth(ui.tabSidePanelWidth, current.tabSidePanelWidth),
    combinedDiffFileTreeWidth: clampCombinedDiffFileTreeWidth(
      ui.combinedDiffFileTreeWidth,
      undefined,
      current.combinedDiffFileTreeWidth
    )
  }
}
