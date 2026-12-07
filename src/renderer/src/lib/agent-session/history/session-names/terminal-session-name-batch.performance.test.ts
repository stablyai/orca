// @vitest-environment happy-dom
// Perf contract for #58847 (STA-16413): a pass that names a restored fleet of tabs rewrites the
// stored names once, not once per tab.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { reconcileTerminalSessionNames } from './terminal-session-name-pass'
import {
  batchTerminalSessionNameWrites,
  getSavedTerminalSessionName,
  saveTerminalSessionName,
  subscribeTerminalSessionNames,
  TERMINAL_SESSION_NAMES_STORAGE_KEY
} from './terminal-session-names'

const WT = 'wt-1'
const LEAF = '00000000-0000-4000-8000-000000000001'

/** `count` named terminal tabs in one local worktree, each running its own Claude session. */
function seedNamedClaudeTabs(count: number): void {
  const tabs: TerminalTab[] = []
  const statuses: [string, AgentStatusEntry][] = []
  const layouts: AppState['terminalLayoutsByTabId'] = {}
  for (let index = 0; index < count; index++) {
    const tabId = `tab-${index}`
    const paneKey = `${tabId}:${LEAF}`
    tabs.push({
      id: tabId,
      ptyId: null,
      worktreeId: WT,
      title: 'claude',
      customTitle: `Name ${index}`,
      color: null,
      sortOrder: index,
      createdAt: 0
    })
    layouts[tabId] = {
      root: { type: 'leaf', leafId: LEAF },
      activeLeafId: LEAF,
      expandedLeafId: null
    }
    statuses.push([
      paneKey,
      {
        state: 'working',
        prompt: '',
        updatedAt: 1,
        stateStartedAt: 1,
        agentType: 'claude',
        paneKey,
        tabId,
        worktreeId: WT,
        providerSession: { key: 'session_id', id: `s-${index}` },
        stateHistory: []
      }
    ])
  }
  useAppStore.setState({
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local',
    tabsByWorktree: { [WT]: tabs },
    terminalLayoutsByTabId: layouts,
    agentStatusByPaneKey: acceptedAgentStatuses(statuses),
    sleepingAgentSessionsByPaneKey: {},
    agentConversationsByPaneKey: {},
    getKnownWorktreeById: (id: string) =>
      id === WT ? makeWorktree({ id, repoId: 'repo-1', path: '/repo' }) : undefined
  })
}

function storageWrites(spy: ReturnType<typeof vi.spyOn>): number {
  return spy.mock.calls.filter(([key]) => key === TERMINAL_SESSION_NAMES_STORAGE_KEY).length
}

describe('terminal session name writes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('saves a restored fleet of named tabs in one storage write', () => {
    seedNamedClaudeTabs(40)
    const setItem = vi.spyOn(localStorage, 'setItem')

    reconcileTerminalSessionNames(useAppStore.getState())

    expect(storageWrites(setItem)).toBe(1)
    expect(getSavedTerminalSessionName('local', 'claude', 's-0')).toBe('Name 0')
    expect(getSavedTerminalSessionName('local', 'claude', 's-39')).toBe('Name 39')
    const stored = JSON.parse(localStorage.getItem(TERMINAL_SESSION_NAMES_STORAGE_KEY) ?? '{}')
    expect(Object.keys(stored)).toHaveLength(40)
  })

  it('shows a batch its own saves before they reach storage, and notifies once', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeTerminalSessionNames(listener)
    const setItem = vi.spyOn(localStorage, 'setItem')

    batchTerminalSessionNameWrites(() => {
      for (const id of ['a', 'b', 'c']) {
        saveTerminalSessionName({
          executionHostId: 'local',
          sessionId: id,
          agent: 'claude',
          tabId: `tab-${id}`,
          title: `Name ${id}`
        })
      }
      expect(getSavedTerminalSessionName('local', 'claude', 'b')).toBe('Name b')
      expect(storageWrites(setItem)).toBe(0)
    })

    expect(storageWrites(setItem)).toBe(1)
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })
})
