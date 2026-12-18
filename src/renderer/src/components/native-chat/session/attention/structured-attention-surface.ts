/** Structured subjects pair tab/session ids one-to-one; groupId is the unified tab id, never its enclosing split-layout group. */
import type { useAppStore } from '@/store'
import type {
  AgentAttentionSubject,
  AgentAttentionSurface,
  AgentAttentionSurfaceAdmission,
  AgentAttentionSurfaceSubject
} from '@/attention/agent-attention-contract'
import { isTabOnScreen, isWorkspaceOnScreen } from '@/attention/agent-auto-ack-targets'
import type { AgentAttentionRequest } from '@/attention/agent-attention-policy'
import { isWorkspaceNotificationMutedBySidebarFilters } from '@/attention/hidden-workspace-notification-mute'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { StructuredTab } from '../status/structured-agent-session-tabs'
import {
  findTabByChatPaneKey,
  isStructuredTab
} from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import { readBotBackgroundSessionTabs } from '../../../bots/bot-background-sessions'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isAgentNeedsInputAlert } from '../../../../../../shared/notifications/mobile-push-alert'

type StoreSnapshot = ReturnType<typeof useAppStore.getState>

type WorkspaceTabs = StoreSnapshot['unifiedTabsByWorktree']

// Repeated attention scans usually address the same tab. Keep one lookup per immutable snapshot.
const lastViewedTab = new WeakMap<WorkspaceTabs, { id: string; tab: Tab | undefined }>()

function viewedTab(unifiedTabsByWorktree: WorkspaceTabs, id: string): Tab | undefined {
  const last = lastViewedTab.get(unifiedTabsByWorktree)
  if (last?.id === id) {
    return last.tab
  }
  for (const tabs of Object.values(unifiedTabsByWorktree)) {
    const tab = tabs.find((candidate) => candidate.id === id)
    if (tab) {
      lastViewedTab.set(unifiedTabsByWorktree, { id, tab })
      return tab
    }
  }
  lastViewedTab.set(unifiedTabsByWorktree, { id, tab: undefined })
  return undefined
}

function structuredTabsIn(state: StoreSnapshot, workspaceId: string): StructuredTab[] {
  return [
    ...(state.unifiedTabsByWorktree[workspaceId] ?? []).filter(isStructuredTab),
    // A bot's tabless sessions still notify; only a group member's open room shows one.
    ...readBotBackgroundSessionTabs().filter((tab) => tab.worktreeId === workspaceId)
  ]
}

/** Resolve a subject only while its tab still owns that session; rebound tabs reject old keys. */
function findSubjectTab(
  state: StoreSnapshot,
  workspaceId: string,
  surfaceKey: string
): StructuredTab | null {
  const tab = findTabByChatPaneKey(structuredTabsIn(state, workspaceId), surfaceKey)
  if (!tab || chatPaneKey(tab.entityId) !== surfaceKey) {
    return null
  }
  return tab
}

function admitStructuredSession(
  state: StoreSnapshot,
  subject: AgentAttentionSurfaceSubject
): AgentAttentionSurfaceAdmission {
  const tab = findTabByChatPaneKey(structuredTabsIn(state, subject.workspaceId), subject.surfaceKey)
  if (!tab) {
    return { admitted: false, cause: 'unknown-surface' }
  }
  return chatPaneKey(tab.entityId) === subject.surfaceKey
    ? { admitted: true, groupId: tab.id }
    : { admitted: false, cause: 'superseded-surface' }
}

function isViewedStructuredTab(
  state: StoreSnapshot,
  workspaceId: string,
  tab: StructuredTab
): boolean {
  return isTabOnScreen(state, workspaceId, tab.id, 'structured')
}

export function createStructuredAttentionSurface(state: StoreSnapshot): AgentAttentionSurface {
  return {
    // Without a renderer PTY, a tab still bound to the host session is this process’s liveness evidence.
    hasLiveSession: (subject: AgentAttentionSubject) =>
      subject.surfaceKey === undefined
        ? structuredTabsIn(state, subject.workspaceId).length > 0
        : findSubjectTab(state, subject.workspaceId, subject.surfaceKey) !== null,
    admitSurface: (subject) => admitStructuredSession(state, subject),
    isSurfaceViewed: (subject) => {
      const tab = findSubjectTab(state, subject.workspaceId, subject.surfaceKey)
      return tab !== null && isViewedStructuredTab(state, subject.workspaceId, tab)
    },
    // Why: in-app selection alone is not viewing — a backgrounded Orca, Settings or an away user still need unread.
    isWorkspaceViewed: (workspaceId) => isWorkspaceOnScreen(state, workspaceId),
    isWorkspaceActive: (workspaceId) => state.activeWorktreeId === workspaceId,
    isWorkspaceMuted: (workspaceId) =>
      isWorkspaceNotificationMutedBySidebarFilters(state, readRuntimeStatuses(), workspaceId),
    resolveViewedSubjectKey: (groupId) => {
      // Stand-ins can change independently of the workspace tabs.
      const tab =
        viewedTab(state.unifiedTabsByWorktree, groupId) ??
        readBotBackgroundSessionTabs().find((candidate) => candidate.id === groupId)
      return tab && isStructuredTab(tab) ? chatPaneKey(tab.entityId) : null
    }
  }
}

/** The "unread only when an agent needs input" fields of a settled chat turn's attention request. */
export function needsInputUnread(
  state: StoreSnapshot,
  agentState: string | undefined
): Pick<AgentAttentionRequest, 'needsInput' | 'unreadOnlyWhenNeedsInput'> {
  return {
    needsInput: isAgentNeedsInputAlert('agent-task-complete', agentState),
    unreadOnlyWhenNeedsInput: state.settings?.notifications?.unreadOnlyWhenAgentNeedsInput === true
  }
}
