import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import * as keyedRecordTransitions from '@/store/record-transitions/keyed-record-transitions'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'

const FIXED_TIME = 1_700_000_000_000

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

  expect(atN.size).toBeLessThanOrEqual(500)
  expect(at10N.size).toBeLessThanOrEqual(500)
  expect(atN.hasPlaced).toBe(true)
  expect(at10N.hasPlaced).toBe(true)
})

it('retires launch config after an earlier update in the same batch', () => {
  const paneKey = 'tab-batched-retire:leaf-0'
  const launchConfig = { agentArgs: '', agentEnv: {} }

  useAppStore.getState().registerAgentLaunchConfig(paneKey, launchConfig, { agentType: 'claude' })
  useAppStore.getState().transactAgentStatuses((tx) => {
    tx.apply({
      paneKey,
      payload: { state: 'working', prompt: 'start', agentType: 'claude' },
      timing: { updatedAt: FIXED_TIME },
      metadata: { launchConfig }
    })
    tx.apply({
      paneKey,
      payload: { state: 'working', prompt: 'retired', agentType: 'claude' },
      timing: { updatedAt: FIXED_TIME + 1 },
      metadata: { launchConfig: null }
    })
  })

  expect(useAppStore.getState().agentStatusByPaneKey.get(paneKey)?.launchAttested).toBe(false)
  expect(useAppStore.getState().agentLaunchConfigByPaneKey[paneKey]).toBeUndefined()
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

function makeChatTab(id: string, entityId: string, worktreeId: string): Tab {
  return {
    id,
    entityId,
    groupId: `group-${worktreeId}`,
    worktreeId,
    contentType: 'agent-session',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: FIXED_TIME,
    agentSessionAgent: 'claude'
  }
}

it('bounds open background done chat tabs across N and 10N while preserving active workspace and active agents', () => {
  const measureChatRetention = (chatCount: number) => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    const activeWt = 'wt-active'
    const activeDoneTab = makeChatTab('tab-active-done', 'session-active-done', activeWt)
    const activeDoneKey = chatPaneKey(activeDoneTab.entityId)
    const bgWorkingTab = makeChatTab('tab-bg-working', 'session-bg-working', 'wt-bg-working')
    const bgWorkingKey = chatPaneKey(bgWorkingTab.entityId)
    const bgWaitingTab = makeChatTab('tab-bg-waiting', 'session-bg-waiting', 'wt-bg-waiting')
    const bgWaitingKey = chatPaneKey(bgWaitingTab.entityId)

    const unifiedTabsByWorktree: Record<string, Tab[]> = {
      [activeWt]: [activeDoneTab],
      'wt-bg-working': [bgWorkingTab],
      'wt-bg-waiting': [bgWaitingTab]
    }
    for (let i = 0; i < chatCount; i++) {
      const wt = `wt-bg-${i}`
      unifiedTabsByWorktree[wt] = [makeChatTab(`tab-bg-${i}`, `session-bg-${i}`, wt)]
    }

    useAppStore.setState({
      activeWorktreeId: activeWt,
      unifiedTabsByWorktree
    })

    const store = useAppStore.getState()
    store.setAgentStatus(
      activeDoneKey,
      { state: 'done', prompt: 'done', agentType: 'claude' },
      undefined,
      { updatedAt: FIXED_TIME },
      { tabId: activeDoneTab.id, worktreeId: activeWt },
      { structuredHostOwned: true }
    )
    store.setAgentStatus(
      bgWorkingKey,
      { state: 'working', prompt: 'working', agentType: 'claude' },
      undefined,
      { updatedAt: FIXED_TIME },
      { tabId: bgWorkingTab.id, worktreeId: 'wt-bg-working' },
      { structuredHostOwned: true }
    )
    store.setAgentStatus(
      bgWaitingKey,
      { state: 'waiting', prompt: 'waiting', agentType: 'claude' },
      undefined,
      { updatedAt: FIXED_TIME },
      { tabId: bgWaitingTab.id, worktreeId: 'wt-bg-waiting' },
      { structuredHostOwned: true }
    )

    for (let i = 0; i < chatCount; i++) {
      const key = chatPaneKey(`session-bg-${i}`)
      useAppStore
        .getState()
        .setAgentStatus(
          key,
          { state: 'done', prompt: 'done', agentType: 'claude' },
          undefined,
          { updatedAt: FIXED_TIME + i + 1 },
          { tabId: `tab-bg-${i}`, worktreeId: `wt-bg-${i}` },
          { structuredHostOwned: true }
        )
    }

    const statuses = useAppStore.getState().agentStatusByPaneKey
    return {
      size: statuses.size,
      hasActiveDone: statuses.has(activeDoneKey),
      hasBgWorking: statuses.has(bgWorkingKey),
      hasBgWaiting: statuses.has(bgWaitingKey),
      hasOldestBg: statuses.has(chatPaneKey('session-bg-0')),
      hasNewestBg: statuses.has(chatPaneKey(`session-bg-${chatCount - 1}`))
    }
  }

  const atN = measureChatRetention(600)
  const at10N = measureChatRetention(2_500)

  expect(atN.size).toBeLessThanOrEqual(500)
  expect(at10N.size).toBeLessThanOrEqual(500)
  expect(atN.hasActiveDone).toBe(true)
  expect(at10N.hasActiveDone).toBe(true)
  expect(atN.hasBgWorking).toBe(true)
  expect(at10N.hasBgWorking).toBe(true)
  expect(atN.hasBgWaiting).toBe(true)
  expect(at10N.hasBgWaiting).toBe(true)
  expect(atN.hasOldestBg).toBe(false)
  expect(at10N.hasOldestBg).toBe(false)
  expect(atN.hasNewestBg).toBe(true)
  expect(at10N.hasNewestBg).toBe(true)

  // Evicted background done chat stays absent until a new status update arrives, which restores it.
  const evictedKey = chatPaneKey('session-bg-0')
  expect(useAppStore.getState().agentStatusByPaneKey.has(evictedKey)).toBe(false)
  useAppStore
    .getState()
    .setAgentStatus(
      evictedKey,
      { state: 'working', prompt: 'resumed', agentType: 'claude' },
      undefined,
      { updatedAt: FIXED_TIME + 100_000 },
      { tabId: 'tab-bg-0', worktreeId: 'wt-bg-0' },
      { structuredHostOwned: true }
    )
  expect(useAppStore.getState().agentStatusByPaneKey.get(evictedKey)?.state).toBe('working')
})

it('preserves placed sleeping panes and their resume records when live overflow has no orphans', () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  const placedTabId = 'tab-placed-sleep'
  const placedLeafId = 'leaf-placed-sleep'
  const placedKey = `${placedTabId}:${placedLeafId}`
  const placedDoneTerminalTabId = 'tab-placed-done'
  const placedDoneTerminalLeafId = 'leaf-placed-done'
  const placedDoneTerminalKey = `${placedDoneTerminalTabId}:${placedDoneTerminalLeafId}`

  const unifiedTabsByWorktree: Record<string, Tab[]> = {}
  for (let i = 0; i < 510; i++) {
    const wt = `wt-live-${i}`
    unifiedTabsByWorktree[wt] = [makeChatTab(`tab-live-${i}`, `session-live-${i}`, wt)]
  }

  useAppStore.setState({
    unifiedTabsByWorktree,
    terminalLayoutsByTabId: {
      [placedTabId]: {
        root: { type: 'leaf', leafId: placedLeafId },
        activeLeafId: placedLeafId,
        expandedLeafId: null
      },
      [placedDoneTerminalTabId]: {
        root: { type: 'leaf', leafId: placedDoneTerminalLeafId },
        activeLeafId: placedDoneTerminalLeafId,
        expandedLeafId: null
      }
    }
  })

  useAppStore
    .getState()
    .setAgentStatus(
      placedKey,
      { state: 'done', prompt: 'sleeping', paneSleep: { ptyId: 'pty-placed' } },
      undefined,
      { updatedAt: FIXED_TIME }
    )
  useAppStore
    .getState()
    .setAgentStatus(placedDoneTerminalKey, { state: 'done', prompt: 'done' }, undefined, {
      updatedAt: FIXED_TIME + 1
    })

  const makeRecovery = (paneKey: string): SleepingAgentSessionRecord => ({
    paneKey,
    worktreeId: 'wt-sleep',
    agent: 'claude',
    providerSession: { key: 'session_id', id: '00000000-0000-4000-8000-000000000001' },
    prompt: 'done',
    state: 'done',
    capturedAt: FIXED_TIME,
    updatedAt: FIXED_TIME
  })
  useAppStore.setState({
    sleepingAgentSessionsByPaneKey: {
      [placedKey]: makeRecovery(placedKey),
      [placedDoneTerminalKey]: makeRecovery(placedDoneTerminalKey)
    }
  })

  // Overflow strictly with live chat tabs (no orphans)
  for (let i = 0; i < 510; i++) {
    useAppStore
      .getState()
      .setAgentStatus(
        chatPaneKey(`session-live-${i}`),
        { state: 'done', prompt: 'done', agentType: 'claude' },
        undefined,
        { updatedAt: FIXED_TIME + 10 + i },
        { tabId: `tab-live-${i}`, worktreeId: `wt-live-${i}` },
        { structuredHostOwned: true }
      )
  }

  const after = useAppStore.getState()
  expect(after.agentStatusByPaneKey.size).toBeLessThanOrEqual(500)
  // Placed sleeping pane is never evicted and keeps its resume record.
  expect(after.agentStatusByPaneKey.has(placedKey)).toBe(true)
  expect(after.sleepingAgentSessionsByPaneKey[placedKey]).toBeDefined()
  // Placed non-sleeping done pane may be evicted over capacity, but its resume record is preserved.
  expect(after.agentStatusByPaneKey.has(placedDoneTerminalKey)).toBe(false)
  expect(after.sleepingAgentSessionsByPaneKey[placedDoneTerminalKey]).toBeDefined()
})

it('evicts in tier order: dead -> fresh unprovable -> live-stale (incl. unconfirmed & expired) -> live-done -> active workspace fallback', () => {
  vi.useFakeTimers()
  try {
    const baseTime = FIXED_TIME
    const afterStale = baseTime + AGENT_STATUS_STALE_AFTER_MS + 10_000
    vi.setSystemTime(baseTime)
    useAppStore.setState(useAppStore.getInitialState(), true)
    const activeWt = 'wt-active'
    const activeDoneTab = makeChatTab('tab-active', 'session-active', activeWt)
    const unconfirmedTab = makeChatTab('tab-unconfirmed', 'session-unconfirmed', 'wt-unconfirmed')
    const expiringDoneTab = makeChatTab('tab-expiring-done', 'session-expiring-done', 'wt-expiring')
    const freshDoneTab = makeChatTab('tab-fresh-done', 'session-fresh-done', 'wt-fresh-done')
    const activeDoneKey = chatPaneKey(activeDoneTab.entityId)
    const unconfirmedKey = chatPaneKey(unconfirmedTab.entityId)
    const expiringDoneKey = chatPaneKey(expiringDoneTab.entityId)
    const freshDoneKey = chatPaneKey(freshDoneTab.entityId)
    const deadTerminalTabId = 'tab-dead-term'
    const deadKey = `${deadTerminalTabId}:leaf-removed`
    const unprovableKey = 'tab-unprovable:leaf-0'

    const unifiedTabsByWorktree: Record<string, Tab[]> = {
      [activeWt]: [activeDoneTab],
      'wt-unconfirmed': [unconfirmedTab],
      'wt-expiring': [expiringDoneTab],
      'wt-fresh-done': [freshDoneTab]
    }
    const fillCount = 494
    for (let i = 0; i < fillCount; i++) {
      const wt = `wt-fill-${i}`
      unifiedTabsByWorktree[wt] = [makeChatTab(`tab-fill-${i}`, `session-fill-${i}`, wt)]
    }
    for (let i = 0; i < 6; i++) {
      const wt = `wt-ov-${i}`
      unifiedTabsByWorktree[wt] = [makeChatTab(`tab-ov-${i}`, `session-ov-${i}`, wt)]
    }

    useAppStore.setState({
      activeWorktreeId: activeWt,
      unifiedTabsByWorktree,
      terminalLayoutsByTabId: {
        [deadTerminalTabId]: {
          root: { type: 'leaf', leafId: 'leaf-existing' },
          activeLeafId: 'leaf-existing',
          expandedLeafId: null
        }
      }
    })

    const store = useAppStore.getState()

    // Seed at baseTime so expiringDoneKey starts fresh in liveDone + candidateExpiries:
    // 1. Active workspace done (oldest timestamp, protected until last fallback)
    store.setAgentStatus(
      activeDoneKey,
      { state: 'done', prompt: 'done', agentType: 'claude' },
      undefined,
      { updatedAt: baseTime },
      { tabId: activeDoneTab.id, worktreeId: activeWt },
      { structuredHostOwned: true }
    )
    // 2. Non-host-owned live done that starts fresh at baseTime and expires via takeDue at afterStale
    store.setAgentStatus(
      expiringDoneKey,
      { state: 'done', prompt: 'done', agentType: 'claude' },
      undefined,
      { updatedAt: baseTime + 2 },
      { tabId: expiringDoneTab.id, worktreeId: 'wt-expiring' }
    )
    // 3. Restored unconfirmed live working row (expiresAt = -Infinity -> immediate liveStale)
    store.setAgentStatus(
      unconfirmedKey,
      { state: 'working', prompt: 'restored', agentType: 'claude', restoredUnconfirmed: true },
      undefined,
      { updatedAt: baseTime + 1 },
      { tabId: unconfirmedTab.id, worktreeId: 'wt-unconfirmed' }
    )

    // Advance wall clock past stale threshold so expiringDoneKey is due in candidateExpiries,
    // while unprovableKey and freshDoneKey remain fresh.
    vi.setSystemTime(afterStale)

    // 4. Fresh host-owned background done
    store.setAgentStatus(
      freshDoneKey,
      { state: 'done', prompt: 'done', agentType: 'claude' },
      undefined,
      { updatedAt: afterStale - 100 },
      { tabId: freshDoneTab.id, worktreeId: 'wt-fresh-done' },
      { structuredHostOwned: true }
    )
    // 5. Fresh unprovable orphan
    store.setAgentStatus(unprovableKey, { state: 'working', prompt: 'orphan' }, undefined, {
      updatedAt: afterStale - 50
    })
    // 6. Dead terminal leaf (tab layout exists without leaf-removed)
    store.setAgentStatus(deadKey, { state: 'working', prompt: 'dead' }, undefined, {
      updatedAt: afterStale - 10
    })

    // Fill remaining 494 slots with fresh host-owned working agents (un-evictable) to reach 500
    for (let i = 0; i < fillCount; i++) {
      useAppStore
        .getState()
        .setAgentStatus(
          chatPaneKey(`session-fill-${i}`),
          { state: 'working', prompt: 'working', agentType: 'claude' },
          undefined,
          { updatedAt: afterStale },
          { tabId: `tab-fill-${i}`, worktreeId: `wt-fill-${i}` },
          { structuredHostOwned: true }
        )
    }

    expect(useAppStore.getState().agentStatusByPaneKey.size).toBe(500)

    const pushLiveWorking = (i: number) => {
      useAppStore
        .getState()
        .setAgentStatus(
          chatPaneKey(`session-ov-${i}`),
          { state: 'working', prompt: 'working', agentType: 'claude' },
          undefined,
          { updatedAt: afterStale + i + 1 },
          { tabId: `tab-ov-${i}`, worktreeId: `wt-ov-${i}` },
          { structuredHostOwned: true }
        )
    }

    // Step 1: evicts dead terminal leaf first
    pushLiveWorking(0)
    expect(useAppStore.getState().agentStatusByPaneKey.has(deadKey)).toBe(false)
    expect(useAppStore.getState().agentStatusByPaneKey.has(unprovableKey)).toBe(true)

    // Step 2: evicts fresh unprovable orphan second
    pushLiveWorking(1)
    expect(useAppStore.getState().agentStatusByPaneKey.has(unprovableKey)).toBe(false)
    expect(useAppStore.getState().agentStatusByPaneKey.has(unconfirmedKey)).toBe(true)

    // Step 3: evicts oldest live-stale (restoredUnconfirmed, updatedAt = baseTime + 1)
    pushLiveWorking(2)
    expect(useAppStore.getState().agentStatusByPaneKey.has(unconfirmedKey)).toBe(false)
    expect(useAppStore.getState().agentStatusByPaneKey.has(expiringDoneKey)).toBe(true)

    // Step 4: evicts expired non-host-owned live-done promoted to live-stale via takeDue (updatedAt = baseTime + 2)
    pushLiveWorking(3)
    expect(useAppStore.getState().agentStatusByPaneKey.has(expiringDoneKey)).toBe(false)
    expect(useAppStore.getState().agentStatusByPaneKey.has(freshDoneKey)).toBe(true)

    // Step 5: evicts background fresh live-done before active workspace
    pushLiveWorking(4)
    expect(useAppStore.getState().agentStatusByPaneKey.has(freshDoneKey)).toBe(false)
    expect(useAppStore.getState().agentStatusByPaneKey.has(activeDoneKey)).toBe(true)

    // Step 6: active workspace fallback evicts activeDoneKey to keep size bounded at 500
    pushLiveWorking(5)
    expect(useAppStore.getState().agentStatusByPaneKey.has(activeDoneKey)).toBe(false)
    expect(useAppStore.getState().agentStatusByPaneKey.size).toBe(500)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps 600 layoutless open terminals with working, 31-min-quiet waiting, and blocked agents without eviction', () => {
  vi.useFakeTimers()
  try {
    const start = FIXED_TIME
    const quietWaitingAt = start
    const now = start + AGENT_STATUS_STALE_AFTER_MS + 60_000
    vi.setSystemTime(now)
    useAppStore.setState(useAppStore.getInitialState(), true)

    const tabsByWorktree: Record<string, ReturnType<typeof makeTab>[]> = {}
    const panes = Array.from({ length: 600 }, (_, i) => {
      const worktreeId = `wt-term-${i}`
      const tabId = `tab-term-${i}`
      tabsByWorktree[worktreeId] = [makeTab({ id: tabId, worktreeId })]
      const state = (['working', 'waiting', 'blocked'] as const)[i % 3]!
      return {
        paneKey: `${tabId}:leaf-0`,
        tabId,
        worktreeId,
        state,
        updatedAt: state === 'waiting' ? quietWaitingAt : now
      }
    })
    useAppStore.setState({ tabsByWorktree })

    const store = useAppStore.getState()
    for (const pane of panes) {
      store.setAgentStatus(
        pane.paneKey,
        { state: pane.state, prompt: pane.state, agentType: 'claude' },
        undefined,
        { updatedAt: pane.updatedAt, stateStartedAt: pane.updatedAt },
        { tabId: pane.tabId, worktreeId: pane.worktreeId }
      )
    }

    const statuses = useAppStore.getState().agentStatusByPaneKey
    expect(statuses.size).toBe(600)
    for (const pane of panes) {
      expect(statuses.get(pane.paneKey)?.state).toBe(pane.state)
    }
  } finally {
    vi.useRealTimers()
  }
})
