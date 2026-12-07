import type { AppState } from '@/store/types'
import { isFreshNonDoneAgentStatus } from '../../../shared/agent-status/contracts/agent-status-freshness'
import { isAgentStatusHeldOpenByChildWork } from '../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { isAgentNeedsInputAlert } from '../../../shared/notifications/mobile-push-alert'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../shared/workspace-layout/stable-pane-id'
import { getWorktreeStatus } from '@/lib/workspace/activity/worktree-status'

export type WorkspaceAllDoneNotificationGateState = Pick<
  AppState,
  | 'settings'
  | 'agentStatusByPaneKey'
  | 'tabsByWorktree'
  | 'ptyIdsByTabId'
  | 'runtimePaneTitlesByTabId'
  | 'terminalLayoutsByTabId'
>

export type WorkspaceAllDoneNotificationCheck = {
  worktreeId: string
  paneKey?: string | null
  source: string
  agentState?: string
  now?: number
}

/**
 * When `notifyOnlyWhenWorkspaceAgentsDone` is enabled, hold completion alerts while any other
 * agent in the same workspace — or live child work beneath this pane — is still active.
 * Input-needed prompts (`waiting` / `blocked`) always pass through immediately.
 */
export function shouldDeferWorkspaceCompletionNotification(
  state: WorkspaceAllDoneNotificationGateState,
  input: WorkspaceAllDoneNotificationCheck
): boolean {
  if (state.settings?.notifications?.notifyOnlyWhenWorkspaceAgentsDone !== true) {
    return false
  }
  if (input.source !== 'agent-task-complete') {
    return false
  }
  if (isAgentNeedsInputAlert(input.source, input.agentState)) {
    return false
  }

  const now = input.now ?? Date.now()
  const entries = state.agentStatusByPaneKey.projection.entries(
    input.worktreeId,
    state.agentStatusByPaneKey
  )
  for (const entry of entries) {
    if (!isFreshNonDoneAgentStatus(entry, now)) {
      continue
    }
    if (entry.paneKey !== input.paneKey) {
      return true
    }
    if (isAgentStatusHeldOpenByChildWork(entry)) {
      return true
    }
  }

  const tabs = state.tabsByWorktree?.[input.worktreeId]
  if (!tabs || tabs.length === 0) {
    return false
  }
  const summary = state.agentStatusByPaneKey.projection.summary(input.worktreeId)
  const completedPane = resolveCompletedTerminalPane(input.paneKey)
  const agentStatusPaneIdsByTabId = completedPane
    ? withSuppressedPaneId(
        summary.agentStatusPaneIdsByTabId,
        completedPane.tabId,
        completedPane.paneId
      )
    : summary.agentStatusPaneIdsByTabId

  const heuristic = getWorktreeStatus(
    tabs,
    [],
    state.ptyIdsByTabId ?? {},
    state.runtimePaneTitlesByTabId ?? {},
    {
      agentStatusPaneIdsByTabId,
      stalePaneIdsByTabId: summary.stalePaneIdsByTabId,
      terminalLayoutsByTabId: state.terminalLayoutsByTabId
    }
  )
  return heuristic === 'working' || heuristic === 'permission'
}

function resolveCompletedTerminalPane(
  paneKey: string | null | undefined
): { tabId: string; paneId: string } | null {
  if (!paneKey) {
    return null
  }
  const parsed = parsePaneKey(paneKey)
  if (parsed) {
    return { tabId: parsed.tabId, paneId: parsed.leafId }
  }
  const legacy = parseLegacyNumericPaneKey(paneKey)
  if (legacy) {
    return { tabId: legacy.tabId, paneId: legacy.numericPaneId }
  }
  return null
}

function withSuppressedPaneId(
  existing: Record<string, ReadonlySet<string>>,
  tabId: string,
  paneId: string
): Record<string, ReadonlySet<string>> {
  const current = existing[tabId]
  if (current?.has(paneId)) {
    return existing
  }
  const next = new Set(current)
  next.add(paneId)
  return { ...existing, [tabId]: next }
}
