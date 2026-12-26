import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import * as keyedRecordTransitions from '@/store/record-transitions/keyed-record-transitions'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { makeUnifiedTab } from '../../tabs/tab-group.test-fixture'

const FIXED_TIME = 1_700_000_000_000

function makeTerminalTab(id: string, worktreeId: string, sortOrder: number): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: id,
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: FIXED_TIME
  }
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

// Guards #53209: orphaned paneSleep rows must not bypass MAX_LIVE_AGENT_STATUSES eviction,
// while placed sleeping panes remain visible and are never evicted.
it('bounds orphaned sleeping-pane status rows across N and 10N while keeping placed sleeping panes', () => {
  const measureRetained = (orphanCount: number) => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    const placedTabId = 'tab-placed'
    const placedLeafId = 'leaf-placed'
    const placedKey = `${placedTabId}:${placedLeafId}`
    useAppStore.setState({
      terminalLayoutsByTabId: {
        [placedTabId]: {
          root: { type: 'leaf', leafId: placedLeafId },
          activeLeafId: placedLeafId,
          expandedLeafId: null
        }
      }
    })
    useAppStore
      .getState()
      .setAgentStatus(
        placedKey,
        { state: 'done', prompt: 'done', paneSleep: { ptyId: 'pty-placed' } },
        undefined,
        { updatedAt: FIXED_TIME }
      )
    for (let i = 0; i < orphanCount; i++) {
      const tabId = `tab-orphan-${i}`
      useAppStore
        .getState()
        .setAgentStatus(
          `${tabId}:leaf-0`,
          { state: 'done', prompt: 'done', paneSleep: { ptyId: `pty-orphan-${i}` } },
          undefined,
          { updatedAt: FIXED_TIME + i + 1 }
        )
    }
    const statuses = useAppStore.getState().agentStatusByPaneKey
    return { size: statuses.size, hasPlaced: statuses.has(placedKey) }
  }

  const atN = measureRetained(600)
  const at10N = measureRetained(6_000)

  expect(atN.size).toBe(501)
  expect(at10N.size).toBe(501)
  expect(atN.hasPlaced).toBe(true)
  expect(at10N.hasPlaced).toBe(true)
})

it('keeps unfinished open terminals (with and without layouts) over 500 while capping finished rows oldest-first', () => {
  const terminalTabs: TerminalTab[] = []
  const layouts: ReturnType<typeof useAppStore.getState>['terminalLayoutsByTabId'] = {}
  const unfinishedKeys: string[] = []
  for (let i = 0; i < 600; i++) {
    const tabId = `tab-term-${i}`
    const leafId = `leaf-${i}`
    terminalTabs.push(makeTerminalTab(tabId, 'wt-bg', i))
    if (i % 2 === 0) {
      layouts[tabId] = {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null
      }
    }
    unfinishedKeys.push(`${tabId}:${leafId}`)
  }
  const chatTabs = Array.from({ length: 600 }, (_, i) =>
    makeUnifiedTab({
      id: `tab-chat-${i}`,
      entityId: `conv-${i}`,
      groupId: 'g-bg',
      worktreeId: 'wt-bg',
      contentType: 'agent-session',
      agentSessionAgent: 'claude'
    })
  )
  useAppStore.setState({
    tabsByWorktree: { 'wt-bg': terminalTabs },
    terminalLayoutsByTabId: layouts,
    unifiedTabsByWorktree: { 'wt-bg': chatTabs }
  })

  const store = useAppStore.getState()
  for (let i = 0; i < 600; i++) {
    const mode = i % 4
    const state =
      mode === 0 ? 'working' : mode === 1 ? 'waiting' : mode === 2 ? 'blocked' : 'working'
    const updatedAt = mode === 1 ? FIXED_TIME - 31 * 60_000 : FIXED_TIME + i
    store.setAgentStatus(
      unfinishedKeys[i],
      { state, prompt: state, ...(mode === 3 ? { restoredUnconfirmed: true } : {}) },
      undefined,
      { updatedAt },
      { worktreeId: 'wt-bg' }
    )
  }
  const chatKeys: string[] = []
  for (let i = 0; i < 600; i++) {
    const key = chatPaneKey(`conv-${i}`)
    chatKeys.push(key)
    store.setAgentStatus(
      key,
      { state: 'done', prompt: 'done' },
      undefined,
      { updatedAt: FIXED_TIME + 1_000 + i },
      { worktreeId: 'wt-bg' },
      { structuredHostOwned: true }
    )
  }

  const statuses = useAppStore.getState().agentStatusByPaneKey
  expect(statuses.size).toBe(1_100)
  for (const key of unfinishedKeys) {
    expect(statuses.has(key)).toBe(true)
  }
  for (let i = 0; i < 100; i++) {
    expect(statuses.has(chatKeys[i])).toBe(false)
  }
  for (let i = 100; i < 600; i++) {
    expect(statuses.has(chatKeys[i])).toBe(true)
  }

  // 601 unfinished open, 600 lose their place, the last one reports: at most 500 forgettable rows stay.
  useAppStore.setState(useAppStore.getInitialState(), true)
  const displacedTabs: TerminalTab[] = []
  const displacedLayouts: ReturnType<typeof useAppStore.getState>['terminalLayoutsByTabId'] = {}
  const displacedKeys: string[] = []
  for (let i = 0; i < 601; i++) {
    const tabId = `tab-lost-${i}`
    const leafId = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
    displacedTabs.push(makeTerminalTab(tabId, 'wt-bg', i))
    if (i % 2 === 0) {
      displacedLayouts[tabId] = {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null
      }
    }
    displacedKeys.push(`${tabId}:${leafId}`)
  }
  useAppStore.setState({
    tabsByWorktree: { 'wt-bg': displacedTabs },
    terminalLayoutsByTabId: displacedLayouts
  })
  const resetStore = useAppStore.getState()
  for (let i = 0; i < 601; i++) {
    resetStore.setAgentStatus(
      displacedKeys[i],
      { state: 'working', prompt: 'working' },
      undefined,
      { updatedAt: FIXED_TIME + i },
      { worktreeId: 'wt-bg' }
    )
  }
  expect(useAppStore.getState().agentStatusByPaneKey.size).toBe(601)

  const keptTab = displacedTabs[600]
  const keptKey = displacedKeys[600]
  useAppStore.setState({
    tabsByWorktree: { 'wt-bg': [keptTab] },
    terminalLayoutsByTabId: { [keptTab.id]: displacedLayouts[keptTab.id] }
  })
  useAppStore
    .getState()
    .setAgentStatus(
      keptKey,
      { state: 'working', prompt: 'still-working' },
      undefined,
      { updatedAt: FIXED_TIME + 601 },
      { worktreeId: 'wt-bg' }
    )

  const trimmed = useAppStore.getState().agentStatusByPaneKey
  expect(trimmed.has(keptKey)).toBe(true)
  expect(trimmed.size).toBe(501)
})

it('forgets dead panes then oldest finished rows across terminals and chats, keeping floating and active workspaces last', () => {
  const floatingTab = makeTerminalTab('tab-float', FLOATING_TERMINAL_WORKTREE_ID, 0)
  const activeTab = makeTerminalTab('tab-active', 'wt-active', 0)
  const splitTab = makeTerminalTab('tab-split', 'wt-bg', 0)
  const bgTermTab = makeTerminalTab('tab-bg-term', 'wt-bg', 1)
  const chatTabs = Array.from({ length: 498 }, (_, i) =>
    makeUnifiedTab({
      id: `tab-c-${i}`,
      entityId: `c-${i}`,
      groupId: 'g-bg',
      worktreeId: 'wt-bg',
      contentType: 'agent-session',
      agentSessionAgent: 'claude'
    })
  )
  useAppStore.setState({
    activeWorktreeId: 'wt-active',
    tabsByWorktree: {
      [FLOATING_TERMINAL_WORKTREE_ID]: [floatingTab],
      'wt-active': [activeTab],
      'wt-bg': [splitTab, bgTermTab]
    },
    terminalLayoutsByTabId: {
      'tab-split': {
        root: { type: 'leaf', leafId: 'leaf-live' },
        activeLeafId: 'leaf-live',
        expandedLeafId: null
      }
    },
    unifiedTabsByWorktree: { 'wt-bg': chatTabs }
  })

  const store = useAppStore.getState()
  const now = FIXED_TIME + 60 * 60_000
  const floatingKey = 'tab-float:leaf-0'
  const activeKey = 'tab-active:leaf-0'
  const deadSplitKey = 'tab-split:leaf-closed'
  const oldTerminalKey = 'tab-bg-term:leaf-0'
  // Floating & active are oldest, dead split is newest, old terminal is >30m old yet newer than chat 0.
  store.setAgentStatus(
    floatingKey,
    { state: 'done', prompt: 'float' },
    undefined,
    { updatedAt: FIXED_TIME },
    { worktreeId: FLOATING_TERMINAL_WORKTREE_ID }
  )
  store.setAgentStatus(
    activeKey,
    { state: 'done', prompt: 'active' },
    undefined,
    { updatedAt: FIXED_TIME + 1 },
    { worktreeId: 'wt-active' }
  )
  store.setAgentStatus(
    chatPaneKey('c-0'),
    { state: 'done', prompt: 'oldest-chat' },
    undefined,
    { updatedAt: FIXED_TIME + 2 },
    { worktreeId: 'wt-bg' },
    { structuredHostOwned: true }
  )
  store.setAgentStatus(
    oldTerminalKey,
    { state: 'done', prompt: 'old-term' },
    undefined,
    { updatedAt: FIXED_TIME + 10 },
    { worktreeId: 'wt-bg' }
  )
  store.setAgentStatus(
    deadSplitKey,
    { state: 'working', prompt: 'closed-leaf' },
    undefined,
    { updatedAt: now },
    { worktreeId: 'wt-bg' }
  )
  for (let i = 1; i < 498; i++) {
    store.setAgentStatus(
      chatPaneKey(`c-${i}`),
      { state: 'done', prompt: 'chat' },
      undefined,
      { updatedAt: now + i },
      { worktreeId: 'wt-bg' },
      { structuredHostOwned: true }
    )
  }

  const statuses = useAppStore.getState().agentStatusByPaneKey
  expect(statuses.size).toBe(500)
  expect(statuses.has(deadSplitKey)).toBe(false)
  expect(statuses.has(chatPaneKey('c-0'))).toBe(false)
  expect(statuses.has(oldTerminalKey)).toBe(true)
  expect(statuses.has(floatingKey)).toBe(true)
  expect(statuses.has(activeKey)).toBe(true)
})

// Guards #53209 perf-scan: evicting a sleeping orphan during a resumable status update
// must materialize sleepingAgentSessionsByPaneKey at most once at R and 10R.
it('materializes sleepingAgentSessionsByPaneKey once per eviction frame across R and 10R', () => {
  const measureMaterializations = (recoveryCount: number) => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    const makeRecovery = (paneKey: string, index: number): SleepingAgentSessionRecord => ({
      paneKey,
      worktreeId: `wt-${index}`,
      agent: 'claude',
      providerSession: {
        key: 'session_id',
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
      },
      prompt: 'done',
      state: 'done',
      capturedAt: FIXED_TIME + index,
      updatedAt: FIXED_TIME + index
    })
    for (let i = 0; i < 500; i++) {
      useAppStore
        .getState()
        .setAgentStatus(
          `tab-sleep-${i}:leaf-0`,
          { state: 'done', prompt: 'done', paneSleep: { ptyId: `pty-sleep-${i}` } },
          undefined,
          { updatedAt: FIXED_TIME + i }
        )
    }
    const rawRecovery: Record<string, SleepingAgentSessionRecord> = {}
    for (let i = 0; i < recoveryCount; i++) {
      const key = i === 0 ? 'tab-sleep-0:leaf-0' : `tab-extra-${i}:leaf-0`
      rawRecovery[key] = makeRecovery(key, i)
    }
    useAppStore.setState({ sleepingAgentSessionsByPaneKey: rawRecovery })
    const incomingKey = 'tab-incoming:leaf-0'
    const replace = keyedRecordTransitions.replaceRecordEntries
    let currentRecovery: object = rawRecovery
    let materializations = 0
    const replaceSpy = vi
      .spyOn(keyedRecordTransitions, 'replaceRecordEntries')
      .mockImplementation((record, entries) => {
        const next = replace(record, entries)
        if (record === currentRecovery) {
          materializations += 1
          currentRecovery = next
        }
        return next
      })
    try {
      useAppStore.getState().setAgentStatus(
        incomingKey,
        { state: 'working', prompt: 'working', agentType: 'claude' },
        undefined,
        { updatedAt: FIXED_TIME + 10_000 },
        { worktreeId: 'wt-incoming' },
        {
          providerSession: {
            key: 'session_id',
            id: '11111111-1111-4111-8111-111111111111'
          }
        }
      )
      const after = useAppStore.getState().sleepingAgentSessionsByPaneKey
      expect(after['tab-sleep-0:leaf-0']).toBeUndefined()
      expect(after[incomingKey]?.paneKey).toBe(incomingKey)
      return materializations
    } finally {
      replaceSpy.mockRestore()
    }
  }

  expect(measureMaterializations(750)).toBe(1)
  expect(measureMaterializations(7_500)).toBe(1)
})
