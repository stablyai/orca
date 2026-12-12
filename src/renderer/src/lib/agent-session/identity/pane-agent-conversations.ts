import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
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

/** Each tab's conversation: live, sleeping, then its last reported identity. */
export function collectAgentPaneConversations<Agent extends AgentType>(
  state: AppState,
  isAgent: (agent: AgentType | null | undefined) => agent is Agent,
  options: {
    /** Skip sleeping records: those remember a conversation after its agent exited. */
    runningAgentsOnly?: boolean
    includeLastReported?: boolean
    pane?: { worktreeId: string; paneKey: string }
    tab?: { worktreeId: string; tabId: string }
    worktreeId?: string
    /** A paired host that publishes a tab's session name is its only writer; an in-flight result rechecks this. */
    skipHostNamedTabs?: boolean
  } = {}
): AgentPaneConversation<Agent>[] {
  // A viewed teammate's panes are theirs: this window names and titles none of them.
  const addressedWorkspace =
    options.pane?.worktreeId ?? options.tab?.worktreeId ?? options.worktreeId
  if (addressedWorkspace !== undefined && isPersonWorkspaceKey(addressedWorkspace)) {
    return []
  }
  const sources = sharedSources(state)

  if (options.pane) {
    const tabId = tabIdFromPaneKey(
      options.pane.paneKey,
      state.agentStatusByPaneKey.get(options.pane.paneKey)?.tabId ??
        state.sleepingAgentSessionsByPaneKey[options.pane.paneKey]?.tabId
    )
    if (!tabId) {
      return []
    }
    const tab = findLastTabWithId(state.tabsByWorktree, options.pane.worktreeId, tabId)
    if (!tab) {
      return []
    }
    const resolved = resolveTabAgentPaneConversation(
      state,
      tab,
      options.pane.worktreeId,
      isAgent,
      {
        runningAgentsOnly: options.runningAgentsOnly,
        includeLastReported: options.includeLastReported,
        skipHostNamedTabs: options.skipHostNamedTabs,
        paneKey: options.pane.paneKey
      },
      sources
    )
    return resolved ? [resolved] : []
  }

  if (options.tab) {
    const tab = findLastTabWithId(state.tabsByWorktree, options.tab.worktreeId, options.tab.tabId)
    if (!tab) {
      return []
    }
    const resolved = resolveTabAgentPaneConversation(
      state,
      tab,
      options.tab.worktreeId,
      isAgent,
      {
        runningAgentsOnly: options.runningAgentsOnly,
        includeLastReported: options.includeLastReported,
        skipHostNamedTabs: options.skipHostNamedTabs
      },
      sources
    )
    return resolved ? [resolved] : []
  }

  if (options.worktreeId !== undefined) {
    const tabs = Object.hasOwn(state.tabsByWorktree, options.worktreeId)
      ? state.tabsByWorktree[options.worktreeId]
      : undefined
    if (!tabs || tabs.length === 0) {
      return []
    }
    const lastTabById = new Map<string, TerminalTab>()
    for (const tab of tabs) {
      lastTabById.set(tab.id, tab)
    }
    const results: AgentPaneConversation<Agent>[] = []
    for (const tab of lastTabById.values()) {
      const resolved = resolveTabAgentPaneConversation(
        state,
        tab,
        options.worktreeId,
        isAgent,
        {
          runningAgentsOnly: options.runningAgentsOnly,
          includeLastReported: options.includeLastReported,
          skipHostNamedTabs: options.skipHostNamedTabs
        },
        sources
      )
      if (resolved) {
        results.push(resolved)
      }
    }
    return results
  }

  // Preserve base candidate order: last-reported, then sleeping, then live.
  const candidateTabIds = new Set<string>()
  if (!options.runningAgentsOnly || options.includeLastReported) {
    for (const tabId of sharedConversationIndex.tabIds(state.agentConversationsByPaneKey)) {
      candidateTabIds.add(tabId)
    }
  }
  if (!options.runningAgentsOnly) {
    for (const tabId of sharedSleepingIndex.tabIds(state.sleepingAgentSessionsByPaneKey)) {
      candidateTabIds.add(tabId)
    }
  }
  for (const tabId of state.agentStatusByPaneKey.sessionTabIds()) {
    candidateTabIds.add(tabId)
  }

  const results: AgentPaneConversation<Agent>[] = []
  for (const tabId of candidateTabIds) {
    const worktreeId = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
    if (!worktreeId || isPersonWorkspaceKey(worktreeId)) {
      continue
    }
    const tab = findLastTabWithId(state.tabsByWorktree, worktreeId, tabId)
    if (!tab) {
      continue
    }
    const resolved = resolveTabAgentPaneConversation(
      state,
      tab,
      worktreeId,
      isAgent,
      {
        runningAgentsOnly: options.runningAgentsOnly,
        includeLastReported: options.includeLastReported,
        skipHostNamedTabs: options.skipHostNamedTabs
      },
      sources
    )
    if (resolved) {
      results.push(resolved)
    }
  }
  return results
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
