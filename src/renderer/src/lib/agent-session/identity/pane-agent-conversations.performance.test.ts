// Perf contract for Item 962 (renderer-load-924 cost #4): scoping agent pane conversation
// scans to the changed workspace/tab keeps panes scanned per status or title change constant
// at N and 10N workspaces instead of scanning every workspace and pane.
import { afterEach, describe, expect, it } from 'vitest'
import { isAiVaultTitleAgent } from '../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import type {
  AgentStatusEntry,
  AgentType
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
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

function seedFleet(workspaceCount: number): void {
  const tabsByWorktree: Record<string, TerminalTab[]> = {}
  const terminalLayoutsByTabId: Record<
    string,
    { root: { type: 'leaf'; leafId: string }; activeLeafId: string; expandedLeafId: null }
  > = {}
  const liveRows: [string, AgentStatusEntry][] = []
  const sleeping: Record<
    string,
    ReturnType<typeof useAppStore.getState>['sleepingAgentSessionsByPaneKey'][string]
  > = {}
  const conversations: Record<
    string,
    ReturnType<typeof useAppStore.getState>['agentConversationsByPaneKey'][string]
  > = {}

  for (let i = 0; i < workspaceCount; i += 1) {
    const wt = `wt-${i}`
    const agentTab = `tab-${i}-agent`
    const shellTab = `tab-${i}-shell`
    const leaf = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
    const paneKey = `${agentTab}:${leaf}`
    tabsByWorktree[wt] = [makeTab(wt, agentTab, 0), makeTab(wt, shellTab, 1)]
    terminalLayoutsByTabId[agentTab] = {
      root: { type: 'leaf', leafId: leaf },
      activeLeafId: leaf,
      expandedLeafId: null
    }
    const mode = i % 3
    if (mode === 0) {
      liveRows.push([paneKey, makeLiveEntry(wt, agentTab, leaf, `live-s-${i}`)])
    } else if (mode === 1) {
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

function measureAtScale(workspaceCount: number) {
  seedFleet(workspaceCount)
  let predicateCalls = 0
  const countingIsAgent = (agent: AgentType | null | undefined): agent is 'claude' | 'codex' => {
    predicateCalls += 1
    return isAiVaultTitleAgent(agent)
  }

  // 1. Scoped tab query (called per changed runtime pane title)
  const targetTab = { worktreeId: 'wt-0', tabId: 'tab-0-agent' }
  predicateCalls = 0
  const tabResult = collectAgentPaneConversations(useAppStore.getState(), countingIsAgent, {
    tab: targetTab,
    skipHostNamedTabs: true
  })
  expect(tabResult).toHaveLength(1)
  expect(tabResult[0]?.providerSession.id).toBe('live-s-0')
  const scopedTabCalls = predicateCalls

  // 2. Incremental index: warm up once, then measure per-change scans
  const index = createAgentPaneConversationIndex(countingIsAgent, { skipHostNamedTabs: true })
  index.sync(useAppStore.getState())
  expect(index.size).toBe(workspaceCount)

  // 2a. Status heartbeat (same providerSession, changed updatedAt) -> 0 scans
  const leaf0 = '00000000-0000-4000-8000-000000000001'
  const pane0 = `tab-0-agent:${leaf0}`
  useAppStore.setState((s) => ({
    agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
      [pane0, makeLiveEntry('wt-0', 'tab-0-agent', leaf0, 'live-s-0', 2)]
    ])
  }))
  predicateCalls = 0
  const heartbeatSync = index.sync(useAppStore.getState())
  expect(heartbeatSync.changed).toBe(false)
  const heartbeatCalls = predicateCalls

  // 2b. Live session ID change on 1 pane -> scans only that 1 pane
  useAppStore.setState((s) => ({
    agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
      [pane0, makeLiveEntry('wt-0', 'tab-0-agent', leaf0, 'live-s-0-next', 3)]
    ])
  }))
  predicateCalls = 0
  const statusChangeSync = index.sync(useAppStore.getState())
  expect(statusChangeSync.changed).toBe(true)
  expect(index.getByTabId('tab-0-agent')?.providerSession.id).toBe('live-s-0-next')
  const statusChangeCalls = predicateCalls

  // 2c. Sleeping session update on 1 pane -> scans only that 1 pane
  const leaf1 = '00000000-0000-4000-8000-000000000002'
  const pane1 = `tab-1-agent:${leaf1}`
  useAppStore.setState((s) => ({
    sleepingAgentSessionsByPaneKey: replaceRecordEntries<
      (typeof s.sleepingAgentSessionsByPaneKey)[string]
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
  const sleepingSync = index.sync(useAppStore.getState())
  expect(sleepingSync.changed).toBe(true)
  expect(index.getByTabId('tab-1-agent')?.providerSession.id).toBe('sleep-s-1-next')
  const sleepingChangeCalls = predicateCalls

  // 2d. Terminal title update on an unrelated shell tab -> 0 scans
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
  const shellTitleSync = index.sync(useAppStore.getState())
  expect(shellTitleSync.changed).toBe(false)
  const shellTitleCalls = predicateCalls

  // 2e. Workspace switch with unchanged execution host -> 0 scans
  useAppStore.setState({ activeWorktreeId: 'wt-1' })
  predicateCalls = 0
  const switchSync = index.sync(useAppStore.getState())
  expect(switchSync.changed).toBe(false)
  const workspaceSwitchCalls = predicateCalls

  index.clear()
  expect(index.size).toBe(0)
  expect(index.initialized).toBe(false)

  return {
    scopedTabCalls,
    heartbeatCalls,
    statusChangeCalls,
    sleepingChangeCalls,
    shellTitleCalls,
    workspaceSwitchCalls
  }
}

describe('pane agent conversation scan scaling (N vs 10N)', () => {
  it('scans a constant number of panes per status or pane change independent of workspace and tab count', () => {
    const small = measureAtScale(20)
    const large = measureAtScale(200)

    expect(small.scopedTabCalls).toBe(1)
    expect(large.scopedTabCalls).toBe(1)

    expect(small.heartbeatCalls).toBe(0)
    expect(large.heartbeatCalls).toBe(0)

    expect(small.statusChangeCalls).toBe(1)
    expect(large.statusChangeCalls).toBe(1)

    expect(small.sleepingChangeCalls).toBe(1)
    expect(large.sleepingChangeCalls).toBe(1)

    expect(small.shellTitleCalls).toBe(0)
    expect(large.shellTitleCalls).toBe(0)

    expect(small.workspaceSwitchCalls).toBe(0)
    expect(large.workspaceSwitchCalls).toBe(0)
  })
})
