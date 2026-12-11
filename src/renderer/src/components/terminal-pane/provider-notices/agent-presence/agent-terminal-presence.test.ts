import { afterEach, describe, expect, it, vi } from 'vitest'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'

const { testStore } = await vi.hoisted(async () => {
  const { create } = await import('zustand')
  return { testStore: create<Record<string, unknown>>(() => ({})) }
})
vi.mock('@/store/index', () => ({ useAppStore: testStore }))

import { whenAgentTerminalAppears } from './agent-terminal-presence'

function makeTab(
  id: string,
  title = 'shell',
  launchAgent?: TerminalTab['launchAgent']
): TerminalTab {
  return {
    id,
    worktreeId: 'wt-1',
    ptyId: null,
    title,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    ...(launchAgent ? { launchAgent } : {})
  }
}

function makeStatus(paneKey: string, agentType: AgentStatusEntry['agentType']): AgentStatusEntry {
  const now = Date.now()
  return {
    paneKey,
    agentType,
    state: 'working',
    prompt: '',
    updatedAt: now,
    stateStartedAt: now,
    stateHistory: []
  }
}

let unsubscribers: (() => void)[] = []

afterEach(() => {
  for (const stop of unsubscribers) {
    stop()
  }
  unsubscribers = []
  testStore.setState({
    tabsByWorktree: {},
    agentStatusByPaneKey: acceptedAgentStatuses(),
    paneForegroundAgentByPaneKey: {}
  })
})

describe('whenAgentTerminalAppears', () => {
  it('skips scanning agentStatusByPaneKey and paneForegroundAgentByPaneKey on title-only tab updates', () => {
    const nativeChatStatus = acceptedAgentStatuses([
      ['chat-1:leaf-1', makeStatus('chat-1:leaf-1', 'claude')]
    ])
    const tabsByWorktree: Record<string, TerminalTab[]> = {
      'wt-1': [makeTab('tab-1', 'bash')]
    }
    const paneForegroundAgentByPaneKey: Record<string, PaneForegroundAgentEntry> = {
      'tab-other:leaf-1': { agent: 'codex', agentEvidence: 'process-read', shellForeground: false }
    }
    testStore.setState({
      tabsByWorktree,
      agentStatusByPaneKey: nativeChatStatus,
      paneForegroundAgentByPaneKey
    })

    const onAppear = vi.fn()
    unsubscribers.push(whenAgentTerminalAppears('claude', onAppear))
    expect(onAppear).not.toHaveBeenCalled()

    const entriesSpy = vi.spyOn(nativeChatStatus, 'entries')
    const updatedTabs = replaceRecordEntries(tabsByWorktree, [
      ['wt-1', [makeTab('tab-1', 'bash - npm test')]]
    ])
    testStore.setState({ tabsByWorktree: updatedTabs })

    expect(entriesSpy).not.toHaveBeenCalled()
    expect(onAppear).not.toHaveBeenCalled()
  })

  it('triggers when a terminal tab is added after its agentStatusByPaneKey entry already arrived', () => {
    const statusMap = acceptedAgentStatuses([
      ['tab-late:leaf-1', makeStatus('tab-late:leaf-1', 'claude')]
    ])
    const tabsByWorktree: Record<string, TerminalTab[]> = {}
    testStore.setState({
      tabsByWorktree,
      agentStatusByPaneKey: statusMap,
      paneForegroundAgentByPaneKey: {}
    })

    const onAppear = vi.fn()
    unsubscribers.push(whenAgentTerminalAppears('claude', onAppear))
    expect(onAppear).not.toHaveBeenCalled()

    const updatedTabs = replaceRecordEntries(tabsByWorktree, [
      ['wt-1', [makeTab('tab-late', 'claude')]]
    ])
    testStore.setState({ tabsByWorktree: updatedTabs })

    expect(onAppear).toHaveBeenCalledTimes(1)
  })

  it('triggers on addressed paneForegroundAgentByPaneKey writes for the matching agent', () => {
    const initialForeground: Record<string, PaneForegroundAgentEntry> = {}
    testStore.setState({
      tabsByWorktree: { 'wt-1': [makeTab('tab-1')] },
      agentStatusByPaneKey: acceptedAgentStatuses(),
      paneForegroundAgentByPaneKey: initialForeground
    })

    const onAppear = vi.fn()
    unsubscribers.push(whenAgentTerminalAppears('codex', onAppear))
    expect(onAppear).not.toHaveBeenCalled()

    const nextForeground = replaceRecordEntries<PaneForegroundAgentEntry>(initialForeground, [
      ['tab-1:leaf-1', { agent: 'codex', agentEvidence: 'process-read', shellForeground: false }]
    ])
    testStore.setState({ paneForegroundAgentByPaneKey: nextForeground })

    expect(onAppear).toHaveBeenCalledTimes(1)
  })
})
