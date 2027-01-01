import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentStatusEntry,
  AgentStatusState
} from '#shared/agent-status/contracts/agent-status-types'
import {
  AI_VAULT_ANTIGRAVITY_SESSION_TITLES_RUNTIME_CAPABILITY,
  AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY
} from '#shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import type {
  AiVaultSessionTitlesArgs,
  AiVaultSessionTitlesResult,
  AiVaultTitleAgent
} from '#shared/ai-vault/contracts/ai-vault-session-title'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { registerRuntimeTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { useAppStore } from '@/store/index'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import {
  readRuntimeStatuses,
  subscribeAppStoreWithStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { startAiVaultTabTitleSync } from './ai-vault-tab-title-sync'

const WORKTREE_ID = 'wt-title-sync'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'

function makeTab(tabId: string, sortOrder: number): TerminalTab {
  return {
    id: tabId,
    ptyId: `pty-${tabId}`,
    worktreeId: WORKTREE_ID,
    title: 'Agent',
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: 1
  }
}

function makeLiveEntry(
  tabId: string,
  agent: AiVaultTitleAgent,
  sessionId: string,
  state: AgentStatusState,
  updatedAt = 1
): AgentStatusEntry {
  return {
    state,
    prompt: '',
    updatedAt,
    stateStartedAt: 1,
    agentType: agent,
    paneKey: `${tabId}:${LEAF_ID}`,
    tabId,
    worktreeId: WORKTREE_ID,
    providerSession: {
      key: 'session_id',
      id: sessionId,
      transcriptPath: `/tmp/${sessionId}.jsonl`
    },
    stateHistory: []
  }
}

function resetStore(): void {
  useAppStore.setState({
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    runtimePaneTitlesByTabId: {},
    agentStatusByPaneKey: acceptedAgentStatuses([]),
    sleepingAgentSessionsByPaneKey: {},
    agentConversationsByPaneKey: {}
  })
}

async function flushMicrotasks(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
  await Promise.resolve()
  await Promise.resolve()
}

afterEach(() => {
  resetStore()
  vi.useRealTimers()
})

describe('startAiVaultTabTitleSync', () => {
  it('stops periodic title polling once a live tab leaves working status', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    const entries: [string, AgentStatusEntry][] = [
      [`tab-claude:${LEAF_ID}`, makeLiveEntry('tab-claude', 'claude', 'sess-claude', 'waiting')],
      [`tab-codex:${LEAF_ID}`, makeLiveEntry('tab-codex', 'codex', 'sess-codex', 'blocked')],
      [`tab-agy:${LEAF_ID}`, makeLiveEntry('tab-agy', 'antigravity', 'sess-agy', 'done')]
    ]
    useAppStore.setState({
      activeWorktreeId: WORKTREE_ID,
      activeWorkspaceExecutionHostId: 'local',
      tabsByWorktree: {
        [WORKTREE_ID]: [makeTab('tab-claude', 0), makeTab('tab-codex', 1), makeTab('tab-agy', 2)]
      },
      agentStatusByPaneKey: acceptedAgentStatuses(entries)
    })

    const resolveSessionTitles = vi.fn(
      async (args: AiVaultSessionTitlesArgs): Promise<AiVaultSessionTitlesResult> => ({
        titles: args.requests.map((request) => ({
          agent: request.agent,
          sessionId: request.sessionId,
          title: `Title ${request.sessionId}`,
          kind: 'named'
        }))
      })
    )
    const setTimer = vi.fn((callback: () => void, delay: number) => setTimeout(callback, delay))
    const stop = startAiVaultTabTitleSync({
      getState: useAppStore.getState,
      subscribe: subscribeAppStoreWithStatuses,
      subscribeLiveTitles: () => () => {},
      readStatuses: readRuntimeStatuses,
      resolveSessionTitles,
      setTimer,
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)
    })

    try {
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(1)
      expect(setTimer).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(120_000)
      expect(resolveSessionTitles).toHaveBeenCalledTimes(1)
      expect(setTimer).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })

  it('polls every refresh interval while working and runs one final sync on leaving working', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    const paneKey = `tab-claude:${LEAF_ID}`
    const unregisterTab = registerRuntimeTerminalTab({
      tabId: 'tab-claude',
      worktreeId: WORKTREE_ID,
      getManager: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only supplies leaf lookup read by owningPaneId.
        ({
          getNumericIdForLeaf: (leafId: string) => (leafId === LEAF_ID ? 1 : null)
        }) as PaneManager,
      getContainer: () => null,
      getPtyIdForPane: () => null,
      getTabWideAgentHintLeafId: () => null
    })

    const updateStatus = (state: AgentStatusState, updatedAt: number): void => {
      useAppStore.setState((current) => {
        const next = current.agentStatusByPaneKey.replace([
          [paneKey, makeLiveEntry('tab-claude', 'claude', 'sess-claude', state, updatedAt)]
        ])
        next.prepare()()
        return { agentStatusByPaneKey: next }
      })
    }

    useAppStore.setState({
      activeWorktreeId: WORKTREE_ID,
      activeWorkspaceExecutionHostId: 'local',
      tabsByWorktree: { [WORKTREE_ID]: [makeTab('tab-claude', 0)] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [paneKey, makeLiveEntry('tab-claude', 'claude', 'sess-claude', 'working', 1)]
      ])
    })

    const resolveSessionTitles = vi.fn(
      async (args: AiVaultSessionTitlesArgs): Promise<AiVaultSessionTitlesResult> => ({
        titles: args.requests.map((request) => ({
          agent: request.agent,
          sessionId: request.sessionId,
          title: `Title ${request.sessionId}`,
          kind: 'named'
        }))
      })
    )
    const setTimer = vi.fn((callback: () => void, delay: number) => setTimeout(callback, delay))
    const stop = startAiVaultTabTitleSync({
      getState: useAppStore.getState,
      subscribe: subscribeAppStoreWithStatuses,
      subscribeLiveTitles: (listener) =>
        getAppLiveTabTitleStore()?.subscribeAny((tabIds, source) => {
          if (tabIds && source === 'live') {
            listener(tabIds)
          }
        }) ?? (() => {}),
      readStatuses: readRuntimeStatuses,
      resolveSessionTitles,
      setTimer,
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)
    })

    try {
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(1)
      expect(setTimer).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(20_000)
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(2)
      expect(setTimer).toHaveBeenCalledTimes(2)

      // Leaving working runs one final refresh and stops scheduling periodic timers.
      updateStatus('waiting', 2)
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(3)
      expect(setTimer).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(60_000)
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(3)
      expect(setTimer).toHaveBeenCalledTimes(2)

      // Pane title changes still refresh immediately while idle without resuming polling.
      useAppStore.setState({ runtimePaneTitlesByTabId: { 'tab-claude': { 1: 'Renamed' } } })
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(4)
      expect(setTimer).toHaveBeenCalledTimes(2)

      // Live title updates within 5s pace one live refresh without re-arming the 20s full-pass timer.
      await vi.advanceTimersByTimeAsync(1_000)
      getAppLiveTabTitleStore()!.applyUpdates({
        paneTitles: [['tab-claude', { 1: 'Live progress' }]]
      })
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(4)
      expect(setTimer).toHaveBeenCalledTimes(3)
      expect(setTimer).toHaveBeenLastCalledWith(expect.any(Function), 4_000)

      await vi.advanceTimersByTimeAsync(3_999)
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(1)
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(5)
      expect(setTimer).toHaveBeenCalledTimes(3)

      await vi.advanceTimersByTimeAsync(60_000)
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(5)
      expect(setTimer).toHaveBeenCalledTimes(3)

      // Returning to working refreshes immediately and resumes periodic polling.
      updateStatus('working', 3)
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(6)
      expect(setTimer).toHaveBeenCalledTimes(4)

      await vi.advanceTimersByTimeAsync(20_000)
      await flushMicrotasks()
      expect(resolveSessionTitles).toHaveBeenCalledTimes(7)
    } finally {
      getAppLiveTabTitleStore()?.applyUpdates({ paneTitles: [['tab-claude', undefined]] })
      stop()
      unregisterTab()
    }
  })

  it('tracks working transitions during title writes, clears sleeping entries, and catches transitions across capability flaps', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    // Case 1: synchronous status transition during setAiVaultTabTitle (writing === true).
    const paneKey = `tab-claude:${LEAF_ID}`
    useAppStore.setState({
      activeWorktreeId: WORKTREE_ID,
      activeWorkspaceExecutionHostId: 'local',
      tabsByWorktree: { [WORKTREE_ID]: [makeTab('tab-claude', 0)] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [paneKey, makeLiveEntry('tab-claude', 'claude', 'sess-claude', 'working', 1)]
      ])
    })
    let flippedDuringWrite = false
    const stopFlipper = useAppStore.subscribe((state) => {
      if (
        !flippedDuringWrite &&
        state.tabsByWorktree[WORKTREE_ID]?.[0]?.aiVaultTitle?.title === 'Title sess-claude'
      ) {
        flippedDuringWrite = true
        const next = state.agentStatusByPaneKey.replace([
          [paneKey, makeLiveEntry('tab-claude', 'claude', 'sess-claude', 'waiting', 2)]
        ])
        next.prepare()()
        useAppStore.setState({ agentStatusByPaneKey: next })
      }
    })
    const resolveWrite = vi.fn(
      async (args: AiVaultSessionTitlesArgs): Promise<AiVaultSessionTitlesResult> => ({
        titles: args.requests.map((request) => ({
          agent: request.agent,
          sessionId: request.sessionId,
          title: `Title ${request.sessionId}`,
          kind: 'named'
        }))
      })
    )
    const setWriteTimer = vi.fn((callback: () => void, delay: number) =>
      setTimeout(callback, delay)
    )
    const stopWrite = startAiVaultTabTitleSync({
      getState: useAppStore.getState,
      subscribe: subscribeAppStoreWithStatuses,
      subscribeLiveTitles: () => () => {},
      readStatuses: readRuntimeStatuses,
      resolveSessionTitles: resolveWrite,
      setTimer: setWriteTimer,
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)
    })
    try {
      await flushMicrotasks()
      expect(flippedDuringWrite).toBe(true)
      expect(resolveWrite).toHaveBeenCalledTimes(2)
      expect(setWriteTimer).not.toHaveBeenCalled()
    } finally {
      stopWrite()
      stopFlipper()
      resetStore()
    }

    // Case 2: live (working) -> sleeping -> live (waiting) clears stale working state.
    useAppStore.setState({
      activeWorktreeId: WORKTREE_ID,
      activeWorkspaceExecutionHostId: 'local',
      tabsByWorktree: { [WORKTREE_ID]: [makeTab('tab-claude', 0)] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [paneKey, makeLiveEntry('tab-claude', 'claude', 'sess-claude', 'working', 1)]
      ])
    })
    const resolveSleep = vi.fn(
      async (args: AiVaultSessionTitlesArgs): Promise<AiVaultSessionTitlesResult> => ({
        titles: args.requests.map((request) => ({
          agent: request.agent,
          sessionId: request.sessionId,
          title: `Title ${request.sessionId}`,
          kind: 'named'
        }))
      })
    )
    const stopSleep = startAiVaultTabTitleSync({
      getState: useAppStore.getState,
      subscribe: subscribeAppStoreWithStatuses,
      subscribeLiveTitles: () => () => {},
      readStatuses: readRuntimeStatuses,
      resolveSessionTitles: resolveSleep,
      setTimer: (callback, delay) => setTimeout(callback, delay),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)
    })
    try {
      await flushMicrotasks()
      expect(resolveSleep).toHaveBeenCalledTimes(1)

      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses([]),
        sleepingAgentSessionsByPaneKey: {
          [paneKey]: {
            agent: 'claude',
            paneKey,
            tabId: 'tab-claude',
            worktreeId: WORKTREE_ID,
            providerSession: {
              key: 'session_id',
              id: 'sess-claude',
              transcriptPath: '/tmp/sess-claude.jsonl'
            },
            capturedAt: 1,
            updatedAt: 1,
            prompt: '',
            state: 'waiting'
          }
        }
      })
      await flushMicrotasks()
      expect(resolveSleep).toHaveBeenCalledTimes(1)

      useAppStore.setState({
        sleepingAgentSessionsByPaneKey: {},
        agentStatusByPaneKey: acceptedAgentStatuses([
          [paneKey, makeLiveEntry('tab-claude', 'claude', 'sess-claude', 'waiting', 2)]
        ])
      })
      await flushMicrotasks()
      expect(resolveSleep).toHaveBeenCalledTimes(1)
    } finally {
      stopSleep()
      resetStore()
    }

    // Case 3: unsupported remote antigravity flap preserves prior working state and catches exit on restore.
    const makeStatuses = (capabilities: string[]): RuntimeStatuses =>
      new Map([
        [
          'env-1',
          {
            checkedAt: 1,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture only sets capabilities read by title freshness helpers.
            status: { capabilities } as RuntimeStatus
          }
        ]
      ])
    const fullCaps = [
      AI_VAULT_ANTIGRAVITY_SESSION_TITLES_RUNTIME_CAPABILITY,
      AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY
    ]
    let currentStatuses = makeStatuses(fullCaps)
    let pendingPrevStatuses: RuntimeStatuses | null = null
    const statusListeners = new Set<
      (
        state: ReturnType<typeof useAppStore.getState>,
        previous: ReturnType<typeof useAppStore.getState>,
        statuses: RuntimeStatuses,
        previousStatuses: RuntimeStatuses
      ) => void
    >()
    const setStatuses = (next: RuntimeStatuses): void => {
      const prev = currentStatuses
      currentStatuses = next
      const snapshot = useAppStore.getState()
      for (const listener of statusListeners) {
        listener(snapshot, snapshot, next, prev)
      }
    }
    const agyPaneKey = `tab-agy:${LEAF_ID}`
    useAppStore.setState({
      activeWorktreeId: WORKTREE_ID,
      activeWorkspaceExecutionHostId: 'runtime:env-1',
      tabsByWorktree: { [WORKTREE_ID]: [makeTab('tab-agy', 0)] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [agyPaneKey, makeLiveEntry('tab-agy', 'antigravity', 'sess-agy', 'working', 1)]
      ])
    })
    const resolveRemote = vi.fn(
      async (args: AiVaultSessionTitlesArgs): Promise<AiVaultSessionTitlesResult> => ({
        titles: args.requests.map((request) => ({
          agent: request.agent,
          sessionId: request.sessionId,
          title: `Title ${request.sessionId}`,
          kind: 'named'
        }))
      })
    )
    const scheduleRemoteReconcile = vi.fn((callback: () => void) => {
      let cancelled = false
      queueMicrotask(() => {
        if (!cancelled) {
          callback()
        }
      })
      return () => {
        cancelled = true
      }
    })
    const stopRemote = startAiVaultTabTitleSync({
      getState: useAppStore.getState,
      subscribe: (listener) => {
        statusListeners.add(listener)
        const unsubStore = useAppStore.subscribe((state, previous) => {
          const prev = pendingPrevStatuses ?? currentStatuses
          pendingPrevStatuses = null
          listener(state, previous, currentStatuses, prev)
        })
        return () => {
          statusListeners.delete(listener)
          unsubStore()
        }
      },
      subscribeLiveTitles: () => () => {},
      readStatuses: () => currentStatuses,
      resolveSessionTitles: resolveRemote,
      scheduleReconcile: scheduleRemoteReconcile,
      setTimer: (callback, delay) => setTimeout(callback, delay),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)
    })
    try {
      await flushMicrotasks()
      expect(resolveRemote).toHaveBeenCalledTimes(1)

      setStatuses(makeStatuses([]))
      await flushMicrotasks()
      useAppStore.setState((current) => {
        const next = current.agentStatusByPaneKey.replace([
          [agyPaneKey, makeLiveEntry('tab-agy', 'antigravity', 'sess-agy', 'waiting', 2)]
        ])
        next.prepare()()
        return { agentStatusByPaneKey: next }
      })
      await flushMicrotasks()
      expect(resolveRemote).toHaveBeenCalledTimes(1)

      // Unrelated store updates while unsupported must not re-schedule reconcile from a stuck dirty key.
      const scheduledBeforeUnrelated = scheduleRemoteReconcile.mock.calls.length
      useAppStore.setState({ runtimePaneTitlesByTabId: { 'tab-unrelated': { 1: 'ping' } } })
      await flushMicrotasks()
      expect(scheduleRemoteReconcile).toHaveBeenCalledTimes(scheduledBeforeUnrelated)

      setStatuses(makeStatuses(fullCaps))
      await flushMicrotasks()
      expect(resolveRemote).toHaveBeenCalledTimes(2)

      // Restore capability in the same notification as a storedAiVaultTitlesChanged update (no status change).
      useAppStore.setState((current) => {
        const otherKey = `tab-other-remote:${LEAF_ID}`
        const next = current.agentStatusByPaneKey.replace([
          [agyPaneKey, makeLiveEntry('tab-agy', 'antigravity', 'sess-agy', 'working', 3)],
          [otherKey, makeLiveEntry('tab-other-remote', 'claude', 'sess-other-remote', 'waiting', 3)]
        ])
        next.prepare()()
        return {
          tabsByWorktree: {
            [WORKTREE_ID]: [
              ...(current.tabsByWorktree[WORKTREE_ID] ?? []),
              makeTab('tab-other-remote', 1)
            ]
          },
          agentStatusByPaneKey: next
        }
      })
      await flushMicrotasks()
      expect(resolveRemote).toHaveBeenCalledTimes(3)

      setStatuses(makeStatuses([]))
      await flushMicrotasks()
      useAppStore.setState((current) => {
        const next = current.agentStatusByPaneKey.replace([
          [agyPaneKey, makeLiveEntry('tab-agy', 'antigravity', 'sess-agy', 'waiting', 4)]
        ])
        next.prepare()()
        return { agentStatusByPaneKey: next }
      })
      await flushMicrotasks()
      expect(resolveRemote).toHaveBeenCalledTimes(3)

      // An unrelated full pass while unsupported must not overwrite tab-agy's remembered working state.
      useAppStore.setState((current) => ({
        tabsByWorktree: {
          [WORKTREE_ID]: (current.tabsByWorktree[WORKTREE_ID] ?? []).map((tab) =>
            tab.id === 'tab-other-remote'
              ? {
                  ...tab,
                  aiVaultTitle: {
                    agent: 'claude' as const,
                    sessionId: 'sess-other-remote',
                    title: 'Mid-flap title',
                    kind: 'named' as const
                  }
                }
              : tab
          )
        }
      }))
      await flushMicrotasks()
      expect(resolveRemote).toHaveBeenCalledTimes(3)

      // Deliver a single notification combining capability restoration with storedAiVaultTitlesChanged on tab-other-remote.
      pendingPrevStatuses = currentStatuses
      currentStatuses = makeStatuses(fullCaps)
      useAppStore.setState((current) => ({
        tabsByWorktree: {
          [WORKTREE_ID]: (current.tabsByWorktree[WORKTREE_ID] ?? []).map((tab) =>
            tab.id === 'tab-other-remote'
              ? {
                  ...tab,
                  aiVaultTitle: {
                    agent: 'claude' as const,
                    sessionId: 'sess-other-remote',
                    title: 'Updated title',
                    kind: 'named' as const
                  }
                }
              : tab
          )
        }
      }))
      await flushMicrotasks()
      expect(resolveRemote).toHaveBeenCalledTimes(4)
      expect(resolveRemote.mock.calls[3]?.[0].requests.map((request) => request.sessionId)).toEqual(
        ['sess-agy']
      )
    } finally {
      stopRemote()
      resetStore()
    }

    // Case 4: unrelated full pass after >= 10s must not re-scan a non-working tab.
    useAppStore.setState({
      activeWorktreeId: WORKTREE_ID,
      activeWorkspaceExecutionHostId: 'local',
      tabsByWorktree: { [WORKTREE_ID]: [makeTab('tab-claude', 0)] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [paneKey, makeLiveEntry('tab-claude', 'claude', 'sess-claude', 'waiting', 1)]
      ])
    })
    const resolveIdle = vi.fn(
      async (args: AiVaultSessionTitlesArgs): Promise<AiVaultSessionTitlesResult> => ({
        titles: args.requests.map((request) => ({
          agent: request.agent,
          sessionId: request.sessionId,
          title: `Title ${request.sessionId}`,
          kind: 'named'
        }))
      })
    )
    const stopIdle = startAiVaultTabTitleSync({
      getState: useAppStore.getState,
      subscribe: subscribeAppStoreWithStatuses,
      subscribeLiveTitles: () => () => {},
      readStatuses: readRuntimeStatuses,
      resolveSessionTitles: resolveIdle,
      setTimer: (callback, delay) => setTimeout(callback, delay),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)
    })
    try {
      await flushMicrotasks()
      expect(resolveIdle).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(25_000)
      useAppStore.setState((current) => {
        const otherKey = `tab-other:${LEAF_ID}`
        const next = current.agentStatusByPaneKey.replace([
          [otherKey, makeLiveEntry('tab-other', 'claude', 'sess-other', 'working', 2)]
        ])
        next.prepare()()
        return {
          tabsByWorktree: {
            [WORKTREE_ID]: [...(current.tabsByWorktree[WORKTREE_ID] ?? []), makeTab('tab-other', 1)]
          },
          agentStatusByPaneKey: next
        }
      })
      await flushMicrotasks()
      expect(resolveIdle).toHaveBeenCalledTimes(2)
      expect(resolveIdle.mock.calls[1]?.[0].requests.map((request) => request.sessionId)).toEqual([
        'sess-other'
      ])
    } finally {
      stopIdle()
      resetStore()
    }

    // Case 5: restoring host capability fetches an unfetched non-working tab with no other changes.
    currentStatuses = makeStatuses([])
    useAppStore.setState({
      activeWorktreeId: WORKTREE_ID,
      activeWorkspaceExecutionHostId: 'runtime:env-1',
      tabsByWorktree: { [WORKTREE_ID]: [makeTab('tab-agy', 0)] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [agyPaneKey, makeLiveEntry('tab-agy', 'antigravity', 'sess-agy', 'waiting', 1)]
      ])
    })
    const resolveUnfetched = vi.fn(
      async (args: AiVaultSessionTitlesArgs): Promise<AiVaultSessionTitlesResult> => ({
        titles: args.requests.map((request) => ({
          agent: request.agent,
          sessionId: request.sessionId,
          title: `Title ${request.sessionId}`,
          kind: 'named'
        }))
      })
    )
    const stopUnfetched = startAiVaultTabTitleSync({
      getState: useAppStore.getState,
      subscribe: (listener) => {
        statusListeners.add(listener)
        return () => {
          statusListeners.delete(listener)
        }
      },
      subscribeLiveTitles: () => () => {},
      readStatuses: () => currentStatuses,
      resolveSessionTitles: resolveUnfetched,
      setTimer: (callback, delay) => setTimeout(callback, delay),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)
    })
    try {
      await flushMicrotasks()
      expect(resolveUnfetched).toHaveBeenCalledTimes(0)
      setStatuses(makeStatuses(fullCaps))
      await flushMicrotasks()
      expect(resolveUnfetched).toHaveBeenCalledTimes(1)
    } finally {
      stopUnfetched()
      resetStore()
    }

    // Case 6: unsupported dirty tab does not schedule repeated passes on unrelated updates
    // (even alongside a supported non-dirty tab), and still syncs once support returns.
    const claudePeerPaneKey = `tab-claude-peer:${LEAF_ID}`
    currentStatuses = makeStatuses(fullCaps)
    useAppStore.setState({
      activeWorktreeId: WORKTREE_ID,
      activeWorkspaceExecutionHostId: 'runtime:env-1',
      tabsByWorktree: {
        [WORKTREE_ID]: [makeTab('tab-agy', 0), makeTab('tab-claude-peer', 1)]
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [agyPaneKey, makeLiveEntry('tab-agy', 'antigravity', 'sess-agy', 'working', 1)],
        [
          claudePeerPaneKey,
          makeLiveEntry('tab-claude-peer', 'claude', 'sess-claude-peer', 'waiting', 1)
        ]
      ])
    })
    const resolveUnsupportedDirty = vi.fn(
      async (args: AiVaultSessionTitlesArgs): Promise<AiVaultSessionTitlesResult> => ({
        titles: args.requests.map((request) => ({
          agent: request.agent,
          sessionId: request.sessionId,
          title: `Title ${request.sessionId}`,
          kind: 'named'
        }))
      })
    )
    const scheduleReconcileSpy = vi.fn((run: () => void) => {
      let cancelled = false
      queueMicrotask(() => {
        if (!cancelled) {
          run()
        }
      })
      return () => {
        cancelled = true
      }
    })
    const stopUnsupportedDirty = startAiVaultTabTitleSync({
      getState: useAppStore.getState,
      subscribe: (listener) => {
        const unsubStore = useAppStore.subscribe((state, previous) =>
          listener(state, previous, currentStatuses, currentStatuses)
        )
        statusListeners.add(listener)
        return () => {
          unsubStore()
          statusListeners.delete(listener)
        }
      },
      subscribeLiveTitles: () => () => {},
      readStatuses: () => currentStatuses,
      resolveSessionTitles: resolveUnsupportedDirty,
      scheduleReconcile: scheduleReconcileSpy,
      setTimer: (callback, delay) => setTimeout(callback, delay),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)
    })
    try {
      await flushMicrotasks()
      expect(resolveUnsupportedDirty).toHaveBeenCalledTimes(1)

      // Tab leaves working (marks dirty and queues deferred pass), then host loses antigravity title
      // support (while still supporting claude) before the pass runs.
      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses([
          [agyPaneKey, makeLiveEntry('tab-agy', 'antigravity', 'sess-agy', 'waiting', 2)],
          [
            claudePeerPaneKey,
            makeLiveEntry('tab-claude-peer', 'claude', 'sess-claude-peer', 'waiting', 1)
          ]
        ])
      })
      setStatuses(makeStatuses([AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY]))
      await flushMicrotasks()
      expect(resolveUnsupportedDirty).toHaveBeenCalledTimes(1)

      // Unrelated store updates must not keep scheduling full passes while dirty only holds unsupported tabs.
      const schedulesBeforeUnrelated = scheduleReconcileSpy.mock.calls.length
      useAppStore.setState({ runtimePaneTitlesByTabId: { 'tab-unrelated': { 1: 'Other' } } })
      await flushMicrotasks()
      expect(scheduleReconcileSpy.mock.calls.length).toBe(schedulesBeforeUnrelated)

      // Restoring host capability retains the dirty key and runs the pending final sync.
      setStatuses(makeStatuses(fullCaps))
      await flushMicrotasks()
      expect(resolveUnsupportedDirty).toHaveBeenCalledTimes(2)
      expect(
        resolveUnsupportedDirty.mock.calls[1]?.[0].requests.map((request) => request.sessionId)
      ).toEqual(['sess-agy'])
    } finally {
      stopUnsupportedDirty()
    }
  })
})
