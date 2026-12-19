import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { acceptedAgentStatuses } from '../agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

const initial = useAppStore.getInitialState()
const WORKTREE = 'wt'
const TAB = 'tab-1'
const LEAF = '11111111-1111-4111-8111-111111111111'
const PANE = `${TAB}:${LEAF}`

function status(stateStartedAt: number): AgentStatusEntry {
  return {
    paneKey: PANE,
    state: 'done',
    prompt: '',
    updatedAt: stateStartedAt,
    stateStartedAt,
    stateHistory: []
  }
}

function tab(): TerminalTab {
  return {
    id: TAB,
    ptyId: null,
    worktreeId: WORKTREE,
    title: 'Terminal',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

afterEach(() => {
  useAppStore.setState(initial, true)
})

it('does not restore a read terminal bell for the same acknowledged turn', () => {
  useAppStore.setState({
    activeView: 'settings',
    activeWorktreeId: null,
    settings: null,
    persistedUIReady: false,
    workspaceSessionReady: false,
    tabsByWorktree: { [WORKTREE]: [tab()] },
    agentStatusByPaneKey: acceptedAgentStatuses([[PANE, status(1_000)]]),
    acknowledgedAgentsByPaneKey: { [PANE]: 1_500 },
    unreadTerminalTabs: {}
  })

  useAppStore.getState().markTerminalBell({ worktreeId: WORKTREE, tabId: TAB, paneKey: PANE })
  expect(useAppStore.getState().unreadTerminalTabs[TAB]).toBeUndefined()
})

it('still marks a terminal bell for a newer turn', () => {
  useAppStore.setState({
    activeView: 'settings',
    activeWorktreeId: null,
    settings: null,
    persistedUIReady: false,
    workspaceSessionReady: false,
    tabsByWorktree: { [WORKTREE]: [tab()] },
    agentStatusByPaneKey: acceptedAgentStatuses([[PANE, status(2_000)]]),
    acknowledgedAgentsByPaneKey: { [PANE]: 1_500 },
    unreadTerminalTabs: {}
  })

  useAppStore.getState().markTerminalBell({ worktreeId: WORKTREE, tabId: TAB, paneKey: PANE })
  expect(useAppStore.getState().unreadTerminalTabs[TAB]).toBe('terminal-bell')
})

it('keeps a title-based permission prompt audible for an acknowledged turn', () => {
  useAppStore.setState({
    activeView: 'settings',
    activeWorktreeId: null,
    settings: null,
    persistedUIReady: false,
    workspaceSessionReady: false,
    tabsByWorktree: { [WORKTREE]: [tab()] },
    runtimePaneTitlesByTabId: { [TAB]: { 1: 'Claude Code - action required' } },
    agentStatusByPaneKey: acceptedAgentStatuses([[PANE, status(1_000)]]),
    acknowledgedAgentsByPaneKey: { [PANE]: 1_500 },
    unreadTerminalTabs: {}
  })

  useAppStore.getState().markTerminalBell({ worktreeId: WORKTREE, tabId: TAB, paneKey: PANE })
  expect(useAppStore.getState().unreadTerminalTabs[TAB]).toBe('terminal-bell')
})
