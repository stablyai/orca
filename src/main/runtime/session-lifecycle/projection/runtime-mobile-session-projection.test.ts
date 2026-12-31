import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { projectRuntimeMobileSessionTabs } from './runtime-mobile-session-projection'
import { withStructuredChatStatus } from './runtime-mobile-structured-tab-status'
import { titleStructuredConversationTabs } from '../../session-tabs/chat/structured-conversation-tab-title'

function projectAgentStatus(
  agentStatus: AgentStatusEntry,
  hookRow: AgentStatusIpcPayload
): AgentStatusEntry | null | undefined {
  const { tabs } = projectRuntimeMobileSessionTabs(
    {
      worktree: 'wt-1',
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: 'tab-1',
      activeTabType: 'terminal',
      tabs: [
        {
          type: 'terminal',
          id: 'tab-1',
          parentTabId: 'tab-1',
          leafId: 'pane:1',
          title: 'Claude Code',
          launchAgent: 'claude',
          agentStatus,
          isActive: true
        }
      ]
    },
    {
      tabs: new Map(),
      leaves: new Map(),
      ptysById: new Map(),
      getPtyAvailability: () => null,
      isSessionTitlePublisher: () => false,
      getLiveBrowserTabs: () => new Map(),
      isRendererOwnedMobileBrowserTab: () => false,
      getProviderSessionRows: () => [hookRow],
      getProviderSessionSnapshot: () => [hookRow],
      getStatusRows: () => [hookRow],
      getLeafKey: (tabId, leafId) => `${tabId}:${leafId}`,
      findPty: () => null,
      getRetainedStatus: () => null,
      getTrackedTitle: () => null,
      getUntypedLaunchSessionOptions: () => undefined,
      getTitleDisplayClear: () => null,
      issuePtyHandle: () => 'unused',
      recordPty: () => {
        throw new Error('no PTY to record')
      },
      buildPtyStatus: () => ({}),
      sanitizeGroups: (groups) => groups,
      pruneGroupLayout: (layout) => layout ?? null,
      collectTabIds: (tabs) => new Set(tabs.map((tab) => tab.id))
    }
  )
  const tab = tabs[0]
  return tab?.type === 'terminal' ? tab.agentStatus : undefined
}

it('replaces the shared-host marker together with the session a newer hook row names', () => {
  const hookRow: AgentStatusIpcPayload = {
    paneKey: 'tab-1:1',
    connectionId: null,
    agentType: 'claude',
    state: 'working',
    prompt: '',
    stateStartedAt: 2_000,
    receivedAt: 2_000,
    providerSession: { key: 'session_id', id: 'attached' },
    executionHost: 'shared',
    orcaSessionId: 'orca-attached'
  }
  const status: AgentStatusEntry = {
    state: 'working',
    prompt: '',
    updatedAt: 1_000,
    stateStartedAt: 1_000,
    paneKey: 'tab-1:1',
    stateHistory: [],
    agentType: 'claude',
    worktreeId: 'wt-1'
  }

  const shared = projectAgentStatus(status, hookRow)
  expect(shared).toEqual({
    ...status,
    providerSession: { key: 'session_id', id: 'attached' },
    executionHost: 'shared',
    orcaSessionId: 'orca-attached'
  })

  const local = projectAgentStatus(shared ?? status, {
    ...hookRow,
    receivedAt: 3_000,
    providerSession: { key: 'session_id', id: 'local' },
    executionHost: undefined,
    orcaSessionId: undefined
  })
  expect(local).toEqual({ ...status, providerSession: { key: 'session_id', id: 'local' } })
})

it('preserves switched structured chat tab.agent across stale hook status and projects live provider on titling', () => {
  const switchedTab = {
    type: 'agent-session' as const,
    id: 'agent-session:sess-1',
    sessionId: 'sess-1',
    agent: 'antigravity' as const,
    title: 'Antigravity',
    isActive: true
  }
  const staleHookRow: AgentStatusIpcPayload = {
    paneKey: 'agent-session:sess-1',
    worktreeId: 'wt-1',
    connectionId: null,
    agentType: 'claude',
    state: 'working',
    prompt: '',
    stateStartedAt: 2_000,
    receivedAt: 2_000
  }
  const withStatus = withStructuredChatStatus(switchedTab, 'wt-1', () => [staleHookRow])
  expect(withStatus.agent).toBe('antigravity')
  expect(withStatus.chatStatus?.state).toBe('working')

  const staleSnapshot = {
    worktree: 'wt-1',
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: switchedTab.id,
    activeTabType: 'agent-session' as const,
    tabs: [{ ...switchedTab, agent: 'claude' as const, title: 'Claude Code' }]
  }
  const retitle = (snapshot: Parameters<typeof titleStructuredConversationTabs>[0]) =>
    titleStructuredConversationTabs(
      snapshot,
      () => null,
      () => ({ forked: false, agent: 'antigravity' })
    )
  const retitled = retitle(staleSnapshot)
  expect(retitled.tabs[0]).toMatchObject({ agent: 'antigravity', title: 'Antigravity Chat' })
  // Unchanged projection preserves snapshot and tab identity.
  const unchanged = retitle(retitled)
  expect(unchanged).toBe(retitled)
  expect(unchanged.tabs[0]).toBe(retitled.tabs[0])
})
