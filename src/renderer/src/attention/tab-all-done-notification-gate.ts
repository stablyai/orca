import type { AppState } from '@/store/types'
import { isFreshNonDoneAgentStatus } from '../../../shared/agent-status/contracts/agent-status-freshness'
import { isAgentStatusHeldOpenByChildWork } from '../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { isAgentNeedsInputAlert } from '../../../shared/notifications/mobile-push-alert'
import {
  isTerminalLeafId,
  makePaneKey,
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../shared/workspace-layout/stable-pane-id'
import { collectRuntimePaneLeafIds } from '../../../shared/workspace-layout/terminal-topology/runtime-pane-title-leaf-id'
import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import {
  selectVisibleAgentOrchestration,
  type VisibleOrchestrationState
} from '@/runtime/agent-orchestration/visible-agent-orchestration'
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
> &
  Partial<VisibleOrchestrationState>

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
  if (!paneKey || chatPaneKeySessionId(paneKey) !== null) {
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
  const tabPaneKeys = new Set<string>()
  if (input.paneKey) {
    tabPaneKeys.add(input.paneKey)
  }
  if (terminalPane) {
    const layoutRoot = state.terminalLayoutsByTabId?.[terminalPane.tabId]?.root
    if (layoutRoot) {
      for (const leafId of collectRuntimePaneLeafIds(layoutRoot)) {
        if (isTerminalLeafId(leafId)) {
          tabPaneKeys.add(makePaneKey(terminalPane.tabId, leafId))
        }
      }
    }
    for (const siblingKey of state.agentStatusByPaneKey.projection.tabKeys(terminalPane.tabId)) {
      tabPaneKeys.add(siblingKey)
      if (siblingKey === input.paneKey) {
        continue
      }
      const sibling = state.agentStatusByPaneKey.get(siblingKey)
      if (sibling && isFreshNonDoneAgentStatus(sibling, now)) {
        return true
      }
    }
  }

  if (tabPaneKeys.size > 0 && hasActiveOrchestratedDescendant(state, tabPaneKeys, now)) {
    return true
  }

  if (!terminalPane) {
    return false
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

function hasActiveOrchestratedDescendant(
  state: TabAllDoneNotificationGateState,
  seedPaneKeys: ReadonlySet<string>,
  now: number
): boolean {
  const childrenByParent = new Map<string, Set<string>>()
  const link = (parentKey: string | undefined, childKey: string) => {
    if (!parentKey || parentKey === childKey) {
      return
    }
    let children = childrenByParent.get(parentKey)
    if (!children) {
      children = new Set()
      childrenByParent.set(parentKey, children)
    }
    children.add(childKey)
  }

  const visibleOrchestration = selectVisibleAgentOrchestration(state)
  for (const [childKey, context] of Object.entries(visibleOrchestration)) {
    link(context.parentPaneKey, childKey)
  }
  for (const entry of state.agentStatusByPaneKey.values()) {
    link(entry.orchestration?.parentPaneKey, entry.paneKey)
  }

  const visited = new Set<string>(seedPaneKeys)
  const queue = [...seedPaneKeys]
  while (queue.length > 0) {
    const parentKey = queue.shift()!
    const children = childrenByParent.get(parentKey)
    if (!children) {
      continue
    }
    for (const childKey of children) {
      const childStatus = state.agentStatusByPaneKey.get(childKey)
      if (childStatus && isFreshNonDoneAgentStatus(childStatus, now)) {
        return true
      }
      if (!visited.has(childKey)) {
        visited.add(childKey)
        queue.push(childKey)
      }
    }
  }
  return false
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
