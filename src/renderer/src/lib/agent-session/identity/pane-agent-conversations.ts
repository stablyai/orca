import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { AgentPaneConversationIdentity } from '@/store/slices/agent-status/conversation/agent-pane-conversation'
import { getTerminalTabOwnerWorktreeId } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { AppState } from '@/store/types'
import { createPaneRecordTabIndex } from './pane-conversation-record-index'
import {
  conversationIdentityTabId,
  findLastTabWithId,
  resolveTabAgentPaneConversation,
  sameConversationIdentityFact,
  sameSleepingRecordFact,
  sleepingRecordTabId,
  tabIdFromPaneKey,
  type AgentPaneConversation,
  type TabConversationRecordSources
} from './pane-tab-conversation-resolution'

export { findLastTabWithId, type AgentPaneConversation } from './pane-tab-conversation-resolution'

const sharedSleepingIndex = createPaneRecordTabIndex<
  AppState['sleepingAgentSessionsByPaneKey'][string]
>(sleepingRecordTabId, sameSleepingRecordFact)
const sharedConversationIndex = createPaneRecordTabIndex<AgentPaneConversationIdentity>(
  conversationIdentityTabId,
  sameConversationIdentityFact
)

function sharedSources(state: AppState): TabConversationRecordSources {
  return {
    sleepingKeysForTab: (tabId) =>
      sharedSleepingIndex.keysForTab(state.sleepingAgentSessionsByPaneKey, tabId),
    conversationKeysForTab: (tabId) =>
      sharedConversationIndex.keysForTab(state.agentConversationsByPaneKey, tabId)
  }
}

type ConversationScope = {
  /** Skip sleeping records: those remember a conversation after its agent exited. */
  runningAgentsOnly?: boolean
  includeLastReported?: boolean
  pane?: { worktreeId: string; paneKey: string }
  tab?: { worktreeId: string; tabId: string }
  worktreeId?: string
}

function findPaneTab(
  state: AppState,
  { worktreeId, paneKey }: { worktreeId: string; paneKey: string }
): TerminalTab | undefined {
  const tabId = tabIdFromPaneKey(
    paneKey,
    state.agentStatusByPaneKey.get(paneKey)?.tabId ??
      state.sleepingAgentSessionsByPaneKey[paneKey]?.tabId
  )
  return tabId ? findLastTabWithId(state.tabsByWorktree, worktreeId, tabId) : undefined
}

/** The worktree's tabs; of tabs that share an id, the last one. */
function tabsOfWorktree(state: AppState, worktreeId: string): Iterable<TerminalTab> {
  const tabs = Object.hasOwn(state.tabsByWorktree, worktreeId)
    ? state.tabsByWorktree[worktreeId]
    : undefined
  if (!tabs || tabs.length === 0) {
    return []
  }
  const lastTabById = new Map<string, TerminalTab>()
  for (const tab of tabs) {
    lastTabById.set(tab.id, tab)
  }
  return lastTabById.values()
}

/** Ids of all tabs that a last-reported, sleeping or live record names, in that order. */
function tabIdsWithRecords(state: AppState, scope: ConversationScope): Set<string> {
  const tabIds = new Set<string>()
  if (!scope.runningAgentsOnly || scope.includeLastReported) {
    for (const tabId of sharedConversationIndex.tabIds(state.agentConversationsByPaneKey)) {
      tabIds.add(tabId)
    }
  }
  if (!scope.runningAgentsOnly) {
    for (const tabId of sharedSleepingIndex.tabIds(state.sleepingAgentSessionsByPaneKey)) {
      tabIds.add(tabId)
    }
  }
  for (const tabId of state.agentStatusByPaneKey.sessionTabIds()) {
    tabIds.add(tabId)
  }
  return tabIds
}

/** Each tab's conversation: live, sleeping, then its last reported identity. */
export function collectAgentPaneConversations<Agent extends AgentType>(
  state: AppState,
  isAgent: (agent: AgentType | null | undefined) => agent is Agent,
  options: ConversationScope & {
    /** A paired host that publishes a tab's session name is its only writer; an in-flight result rechecks this. */
    skipHostNamedTabs?: boolean
  } = {}
): AgentPaneConversation<Agent>[] {
  const { pane, tab, worktreeId } = options
  // A viewed teammate's panes are theirs: this window names and titles none of them.
  const addressedWorkspace = pane?.worktreeId ?? tab?.worktreeId ?? worktreeId
  if (addressedWorkspace !== undefined && isPersonWorkspaceKey(addressedWorkspace)) {
    return []
  }
  const sources = sharedSources(state)
  const conversations: AgentPaneConversation<Agent>[] = []
  const addConversation = (found: TerminalTab | undefined, ownerWorktreeId: string): void => {
    const conversation =
      found &&
      resolveTabAgentPaneConversation(
        state,
        found,
        ownerWorktreeId,
        isAgent,
        {
          runningAgentsOnly: options.runningAgentsOnly,
          includeLastReported: options.includeLastReported,
          skipHostNamedTabs: options.skipHostNamedTabs,
          paneKey: pane?.paneKey
        },
        sources
      )
    if (conversation) {
      conversations.push(conversation)
    }
  }

  if (pane) {
    addConversation(findPaneTab(state, pane), pane.worktreeId)
  } else if (tab) {
    addConversation(
      findLastTabWithId(state.tabsByWorktree, tab.worktreeId, tab.tabId),
      tab.worktreeId
    )
  } else if (worktreeId !== undefined) {
    for (const worktreeTab of tabsOfWorktree(state, worktreeId)) {
      addConversation(worktreeTab, worktreeId)
    }
  } else {
    for (const tabId of tabIdsWithRecords(state, options)) {
      const ownerId = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
      if (ownerId && !isPersonWorkspaceKey(ownerId)) {
        addConversation(findLastTabWithId(state.tabsByWorktree, ownerId, tabId), ownerId)
      }
    }
  }
  return conversations
}

export function resolvePaneAgentConversation<Agent extends AgentType>(
  state: AppState,
  pane: { worktreeId: string; paneKey: string },
  isAgent: (agent: AgentType | null | undefined) => agent is Agent
): AgentPaneConversation<Agent> | null {
  return collectAgentPaneConversations(state, isAgent, { pane, runningAgentsOnly: true })[0] ?? null
}

/** One pane's conversation survives occupancy cleanup after its agent exits. */
export function resolvePaneLastAgentConversation<Agent extends AgentType>(
  state: AppState,
  pane: { worktreeId: string; paneKey: string },
  isAgent: (agent: AgentType | null | undefined) => agent is Agent
): AgentPaneConversation<Agent> | null {
  return (
    collectAgentPaneConversations(state, isAgent, {
      pane,
      runningAgentsOnly: true,
      includeLastReported: true
    })[0] ?? null
  )
}
