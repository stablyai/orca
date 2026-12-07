import type { AppState } from '@/store/types'
import { isFreshNonDoneAgentStatus } from '../../../shared/agent-status/contracts/agent-status-freshness'
import { isAgentStatusHeldOpenByChildWork } from '../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { isAgentNeedsInputAlert } from '../../../shared/notifications/mobile-push-alert'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../shared/workspace-layout/stable-pane-id'
import { getWorktreeStatus } from '@/lib/workspace/activity/worktree-status'

export type TabAllDoneNotificationGateState = Pick<
  AppState,
  | 'settings'
  | 'agentStatusByPaneKey'
  | 'tabsByWorktree'
  | 'ptyIdsByTabId'
  | 'runtimePaneTitlesByTabId'
  | 'terminalLayoutsByTabId'
  | 'paneForegroundAgentByPaneKey'
>

export type TabAllDoneNotificationCheck = {
  worktreeId: string
  paneKey?: string | null
  source: string
  agentState?: string
  now?: number
}

export function resolveTerminalTabPaneIdentity(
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

/**
 * When `notifyOnlyWhenTabAgentsDone` is enabled, hold completion alerts while any sibling pane in
 * the same tab — or live child/background work beneath this pane — is still active.
 * Sibling tabs in the same workspace never block one another, and input-needed prompts always fire
 * immediately.
 */
export function shouldDeferTabCompletionNotification(
  state: TabAllDoneNotificationGateState,
  input: TabAllDoneNotificationCheck
): boolean {
  if (state.settings?.notifications?.notifyOnlyWhenTabAgentsDone !== true) {
    return false
  }
  if (input.source !== 'agent-task-complete') {
    return false
  }
  if (isAgentNeedsInputAlert(input.source, input.agentState)) {
    return false
  }

  const now = input.now ?? Date.now()
  if (input.paneKey) {
    const own = state.agentStatusByPaneKey.get(input.paneKey)
    if (own && isFreshNonDoneAgentStatus(own, now) && isAgentStatusHeldOpenByChildWork(own)) {
      return true
    }
  }

  const terminalPane = resolveTerminalTabPaneIdentity(input.paneKey)
  if (!terminalPane) {
    return false
  }

  for (const siblingKey of state.agentStatusByPaneKey.projection.tabKeys(terminalPane.tabId)) {
    if (siblingKey === input.paneKey) {
      continue
    }
    const sibling = state.agentStatusByPaneKey.get(siblingKey)
    if (sibling && isFreshNonDoneAgentStatus(sibling, now)) {
      return true
    }
  }

  const tab = state.tabsByWorktree?.[input.worktreeId]?.find(
    (candidate) => candidate.id === terminalPane.tabId
  )
  if (!tab) {
    return false
  }

  const summary = state.agentStatusByPaneKey.projection.summary(input.worktreeId)
  const agentStatusPaneIdsByTabId = withSuppressedPaneId(
    summary.agentStatusPaneIdsByTabId,
    terminalPane.tabId,
    terminalPane.paneId
  )
  const heuristic = getWorktreeStatus(
    [tab],
    [],
    state.ptyIdsByTabId ?? {},
    state.runtimePaneTitlesByTabId ?? {},
    {
      agentStatusPaneIdsByTabId,
      stalePaneIdsByTabId: summary.stalePaneIdsByTabId,
      terminalLayoutsByTabId: state.terminalLayoutsByTabId,
      paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey
    }
  )
  return heuristic === 'working' || heuristic === 'permission'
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
