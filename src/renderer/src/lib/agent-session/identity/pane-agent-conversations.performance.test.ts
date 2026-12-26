// Perf contract for PR #54320: scoping agent pane conversation scans to the changed
// workspace/tab keeps panes scanned per status, metadata-only continuity, or wide-tab
// change constant at N and 10N workspaces and panes.
import { afterEach, describe, expect, it } from 'vitest'
import {
  isAiVaultTitleAgent,
  type AiVaultTitleAgent
} from '../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import type {
  AgentStatusEntry,
  AgentType
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type {
  TerminalPaneLayoutNode,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import { useAppStore } from '@/store/index'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { collectAgentPaneConversations } from './pane-agent-conversations'
import { createAgentPaneConversationIndex } from './pane-agent-conversation-index'

function makeTab(worktreeId: string, tabId: string, sortOrder: number): TerminalTab {
  return {
    id: tabId,
    ptyId: `pty-${tabId}`,
    worktreeId,
    title: 'Claude Code',
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: 1
  }
}

function makeLiveEntry(
  worktreeId: string,
  tabId: string,
  leafId: string,
  sessionId: string,
  updatedAt = 1
): AgentStatusEntry {
  return {
    state: 'working',
    prompt: '',
    updatedAt,
    stateStartedAt: 1,
    agentType: 'claude',
    paneKey: `${tabId}:${leafId}`,
    tabId,
    worktreeId,
    providerSession: {
      key: 'session_id',
      id: sessionId,
      transcriptPath: `/tmp/${sessionId}.jsonl`
    },
    stateHistory: []
  }
}

function leafUuid(index: number): string {
  return `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
}

function buildSplitTree(leaves: readonly string[]): TerminalPaneLayoutNode {
  let node: TerminalPaneLayoutNode = { type: 'leaf', leafId: leaves[0] }
  for (let i = 1; i < leaves.length; i += 1) {
    node = {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: node,
      second: { type: 'leaf', leafId: leaves[i] }
    }
  }
  return node
}

function seedFleet(workspaceCount: number): void {
  const tabsByWorktree: Record<string, TerminalTab[]> = {}
  const terminalLayoutsByTabId: Record<
    string,
    { root: TerminalPaneLayoutNode; activeLeafId: string; expandedLeafId: null }
  > = {}
  const liveRows: [string, AgentStatusEntry][] = []
  const sleeping: AppState['sleepingAgentSessionsByPaneKey'] = {}
  const conversations: AppState['agentConversationsByPaneKey'] = {}

  for (let i = 0; i < workspaceCount; i += 1) {
    const wt = `wt-${i}`
    const agentTab = `tab-${i}-agent`
    const leaf = leafUuid(i)
    const paneKey = `${agentTab}:${leaf}`
    tabsByWorktree[wt] = [makeTab(wt, agentTab, 0), makeTab(wt, `tab-${i}-shell`, 1)]
    terminalLayoutsByTabId[agentTab] = {
      root: { type: 'leaf', leafId: leaf },
      activeLeafId: leaf,
      expandedLeafId: null
    }
    if (i % 3 === 0) {
      liveRows.push([paneKey, makeLiveEntry(wt, agentTab, leaf, `live-s-${i}`)])
    } else if (i % 3 === 1) {
      sleeping[paneKey] = {
        paneKey,
        tabId: agentTab,
        worktreeId: wt,
        agent: 'codex',
        providerSession: { key: 'session_id', id: `sleep-s-${i}` },
        prompt: '',
        state: 'done',
        capturedAt: 1,
        updatedAt: 1,
        origin: 'worktree-sleep'
      }
    } else {
      conversations[paneKey] = {
        agent: 'claude',
        executionHostId: 'local',
        connectionId: null,
        paneKey,
        worktreeId: wt,
        providerSession: { key: 'session_id', id: `last-s-${i}` }
      }
    }
  }

  useAppStore.setState({
    activeWorktreeId: 'wt-0',
    activeWorkspaceExecutionHostId: 'local',
    tabsByWorktree,
    terminalLayoutsByTabId,
    agentStatusByPaneKey: acceptedAgentStatuses(liveRows),
    sleepingAgentSessionsByPaneKey: sleeping,
    agentConversationsByPaneKey: conversations
  })
}

type AppState = ReturnType<typeof useAppStore.getState>

function resetStore(): void {
  useAppStore.setState({
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    agentStatusByPaneKey: acceptedAgentStatuses([]),
    sleepingAgentSessionsByPaneKey: {},
    agentConversationsByPaneKey: {}
  })
}

afterEach(resetStore)

function measureFleetAtScale(workspaceCount: number) {
  seedFleet(workspaceCount)
  let predicateCalls = 0
  const countingIsAgent = (agent: AgentType | null | undefined): agent is AiVaultTitleAgent => {
    predicateCalls += 1
    return isAiVaultTitleAgent(agent)
  }

  predicateCalls = 0
  const tabResult = collectAgentPaneConversations(useAppStore.getState(), countingIsAgent, {
    tab: { worktreeId: 'wt-0', tabId: 'tab-0-agent' },
    skipHostNamedTabs: true
  })
  expect(tabResult[0]?.providerSession.id).toBe('live-s-0')
  const scopedTabCalls = predicateCalls

  const index = createAgentPaneConversationIndex(countingIsAgent, { skipHostNamedTabs: true })
  index.sync(useAppStore.getState())
  expect(index.size).toBe(workspaceCount)

  const pane0 = `tab-0-agent:${leafUuid(0)}`
  useAppStore.setState((s) => ({
    agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
      [pane0, makeLiveEntry('wt-0', 'tab-0-agent', leafUuid(0), 'live-s-0', 2)]
    ])
  }))
  predicateCalls = 0
  expect(index.sync(useAppStore.getState()).changed).toBe(false)
  const heartbeatCalls = predicateCalls

  useAppStore.setState((s) => ({
    agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
      [pane0, makeLiveEntry('wt-0', 'tab-0-agent', leafUuid(0), 'live-s-0-next', 3)]
    ])
  }))
  predicateCalls = 0
  expect(index.sync(useAppStore.getState()).changed).toBe(true)
  expect(index.getByTabId('tab-0-agent')?.providerSession.id).toBe('live-s-0-next')
  const statusChangeCalls = predicateCalls

  const pane1 = `tab-1-agent:${leafUuid(1)}`
  useAppStore.setState((s) => ({
    sleepingAgentSessionsByPaneKey: replaceRecordEntries<
      AppState['sleepingAgentSessionsByPaneKey'][string]
    >(s.sleepingAgentSessionsByPaneKey, [
      [
        pane1,
        {
          ...s.sleepingAgentSessionsByPaneKey[pane1],
          providerSession: { key: 'session_id', id: 'sleep-s-1-next' }
        }
      ]
    ])
  }))
  predicateCalls = 0
  expect(index.sync(useAppStore.getState()).changed).toBe(true)
  const sleepingChangeCalls = predicateCalls

  useAppStore.setState((s) => ({
    tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
      [
        'wt-0',
        s.tabsByWorktree['wt-0'].map((t) =>
          t.id === 'tab-0-shell' ? { ...t, title: 'running build' } : t
        )
      ]
    ])
  }))
  predicateCalls = 0
  expect(index.sync(useAppStore.getState()).changed).toBe(false)
  const shellTitleCalls = predicateCalls

  useAppStore.setState({ activeWorktreeId: 'wt-1' })
  predicateCalls = 0
  expect(index.sync(useAppStore.getState()).changed).toBe(false)
  const workspaceSwitchCalls = predicateCalls

  index.clear()
  expect(index.size).toBe(0)
  return {
    scopedTabCalls,
    heartbeatCalls,
    statusChangeCalls,
    sleepingChangeCalls,
    shellTitleCalls,
    workspaceSwitchCalls
  }
}

function measureWideTabAtScale(paneCount: number) {
  const leaves = Array.from({ length: paneCount }, (_, i) => leafUuid(i))
  const liveRows: [string, AgentStatusEntry][] = []
  const conversations: AppState['agentConversationsByPaneKey'] = {}
  for (let i = 0; i < paneCount; i += 1) {
    const paneKey = `tab-wide:${leaves[i]}`
    liveRows.push([paneKey, makeLiveEntry('wt-wide', 'tab-wide', leaves[i], `wide-s-${i}`)])
    conversations[paneKey] = {
      agent: 'claude',
      executionHostId: 'local',
      connectionId: null,
      paneKey,
      worktreeId: 'wt-wide',
      providerSession: { key: 'session_id', id: `wide-s-${i}` },
      firstStateStartedAt: 1,
      continuity: { state: 'working', stateStartedAt: 1 }
    }
  }
  useAppStore.setState({
    activeWorktreeId: 'wt-wide',
    activeWorkspaceExecutionHostId: 'local',
    tabsByWorktree: { 'wt-wide': [makeTab('wt-wide', 'tab-wide', 0)] },
    terminalLayoutsByTabId: {
      'tab-wide': { root: buildSplitTree(leaves), activeLeafId: leaves[0], expandedLeafId: null }
    },
    agentStatusByPaneKey: acceptedAgentStatuses(liveRows),
    agentConversationsByPaneKey: conversations
  })

  let predicateCalls = 0
  const countingIsAgent = (agent: AgentType | null | undefined): agent is AiVaultTitleAgent => {
    predicateCalls += 1
    return isAiVaultTitleAgent(agent)
  }
  const index = createAgentPaneConversationIndex(countingIsAgent, { skipHostNamedTabs: true })
  index.sync(useAppStore.getState())

  // Warm cached ordered keys for the wide tab, then emit a metadata-only continuity update.
  const cachedBefore = useAppStore.getState().agentStatusByPaneKey.sessionKeysForTab('tab-wide')
  const pane0 = `tab-wide:${leaves[0]}`
  useAppStore.setState((s) => ({
    agentConversationsByPaneKey: replaceRecordEntries<
      AppState['agentConversationsByPaneKey'][string]
    >(s.agentConversationsByPaneKey, [
      [
        pane0,
        {
          ...s.agentConversationsByPaneKey[pane0],
          firstStateStartedAt: 2,
          continuity: { state: 'done', stateStartedAt: 2 }
        }
      ]
    ])
  }))
  predicateCalls = 0
  const metaSync = index.sync(useAppStore.getState())
  expect(metaSync.changed).toBe(false)
  const metadataOnlyCalls = predicateCalls

  // A real non-active conversation identity change reconciles tab-wide reusing cached live order.
  const lastPane = `tab-wide:${leaves[paneCount - 1]}`
  useAppStore.setState((s) => ({
    agentConversationsByPaneKey: replaceRecordEntries<
      AppState['agentConversationsByPaneKey'][string]
    >(s.agentConversationsByPaneKey, [
      [
        lastPane,
        {
          ...s.agentConversationsByPaneKey[lastPane],
          providerSession: { key: 'session_id', id: 'wide-s-changed' }
        }
      ]
    ])
  }))
  predicateCalls = 0
  index.sync(useAppStore.getState())
  const wideReconcileCalls = predicateCalls
  const cachedAfter = useAppStore.getState().agentStatusByPaneKey.sessionKeysForTab('tab-wide')
  expect(cachedAfter).toBe(cachedBefore)
  index.clear()
  return { metadataOnlyCalls, wideReconcileCalls }
}

describe('pane agent conversation scan scaling (N vs 10N)', () => {
  it('scans a constant number of panes per status or pane change across workspaces', () => {
    const small = measureFleetAtScale(20)
    const large = measureFleetAtScale(200)
    expect(small).toEqual({
      scopedTabCalls: 1,
      heartbeatCalls: 0,
      statusChangeCalls: 1,
      sleepingChangeCalls: 1,
      shellTitleCalls: 0,
      workspaceSwitchCalls: 0
    })
    expect(large).toEqual(small)
  })

  it('skips metadata-only continuity updates and reuses cached pane order on wide multi-pane tabs', () => {
    const small = measureWideTabAtScale(20)
    const large = measureWideTabAtScale(200)
    expect(small).toEqual({ metadataOnlyCalls: 0, wideReconcileCalls: 1 })
    expect(large).toEqual({ metadataOnlyCalls: 0, wideReconcileCalls: 1 })
  })
})
