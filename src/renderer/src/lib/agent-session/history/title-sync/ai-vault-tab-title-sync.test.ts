// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { registerRuntimeTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAppStore } from '@/store/index'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  areAgentsQuietForTitleRefresh,
  TITLE_REFRESH_QUIET_MS
} from './ai-vault-tab-title-freshness'
import { startAiVaultTabTitleSync } from './ai-vault-tab-title-sync'

const BASE_NOW = 1_800_000_000_000
const WORKTREE_ID = 'repo-1::/work/app'
const TAB_ID = 'tab-1'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

function makeStatus(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'done',
    prompt: 'Fix tests',
    updatedAt: BASE_NOW - TITLE_REFRESH_QUIET_MS - 10_000,
    evidenceObservedAt: BASE_NOW - TITLE_REFRESH_QUIET_MS - 10_000,
    stateStartedAt: BASE_NOW - TITLE_REFRESH_QUIET_MS - 10_000,
    agentType: 'claude',
    paneKey: PANE_KEY,
    tabId: TAB_ID,
    worktreeId: WORKTREE_ID,
    stateHistory: [],
    providerSession: { key: 'session_id', id: 'sess-1', transcriptPath: '/tmp/sess-1.jsonl' },
    ...overrides
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ai-vault tab title quiet refresh', () => {
  it('skips periodic and failed-read retries while quiet without spinning, keeps immediate scans, and resumes on wake', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW)

    let state: AppState = {
      ...useAppStore.getInitialState(),
      tabsByWorktree: {
        [WORKTREE_ID]: [
          {
            id: TAB_ID,
            ptyId: 'pty-1',
            worktreeId: WORKTREE_ID,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: BASE_NOW - 300_000
          }
        ]
      },
      terminalLayoutsByTabId: {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_ID },
          activeLeafId: LEAF_ID,
          expandedLeafId: null
        }
      },
      agentStatusByPaneKey: acceptedAgentStatuses([[PANE_KEY, makeStatus()]]),
      runtimePaneTitlesByTabId: {},
      setAiVaultTabTitle: (tabId, title) => {
        const tabs = state.tabsByWorktree[WORKTREE_ID] ?? []
        state = {
          ...state,
          tabsByWorktree: {
            ...state.tabsByWorktree,
            [WORKTREE_ID]: tabs.map((tab) =>
              tab.id === tabId ? { ...tab, aiVaultTitle: title ?? undefined } : tab
            )
          }
        }
      }
    }

    const statuses: RuntimeStatuses = new Map()
    const listeners = new Set<
      (s: AppState, prev: AppState, st: RuntimeStatuses, prevSt: RuntimeStatuses) => void
    >()
    const setState = (next: AppState): void => {
      const prev = state
      state = next
      for (const listener of listeners) {
        listener(state, prev, statuses, statuses)
      }
    }

    let inputQuiet = true
    let failFirst = true
    const calls: string[][] = []
    const delays: number[] = []
    const stop = startAiVaultTabTitleSync({
      getState: () => state,
      readStatuses: () => statuses,
      isInputQuiet: () => inputQuiet,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      subscribeLiveTitles: () => () => {},
      scheduleReconcile: (cb) => {
        cb()
        return () => {}
      },
      setTimer: (cb, delay) => {
        delays.push(delay)
        return setTimeout(cb, delay)
      },
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      resolveSessionTitles: async (args) => {
        calls.push(args.requests.map((r) => r.sessionId))
        if (failFirst) {
          failFirst = false
          return { titles: [] }
        }
        return {
          titles: args.requests.map((r) => ({
            agent: r.agent,
            sessionId: r.sessionId,
            title: `Resolved ${calls.length}`,
            kind: 'named' as const
          }))
        }
      }
    })

    const unregisterTab = registerRuntimeTerminalTab({
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID,
      getManager: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: owningPaneId only reads getNumericIdForLeaf on the returned manager.
        ({ getNumericIdForLeaf: (leaf: string) => (leaf === LEAF_ID ? 1 : null) }) as PaneManager,
      getContainer: () => null,
      getPtyIdForPane: () => 'pty-1',
      getTabWideAgentHintLeafId: () => LEAF_ID
    })
    try {
      // First pass runs immediately even while quiet (here returning empty to test failed first read).
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toHaveLength(1)

      // Two 20 s ticks while quiet: 0 requests and full 20 s timer delays (no spin loop).
      await vi.advanceTimersByTimeAsync(40_000)
      expect(calls).toHaveLength(1)
      expect(delays.every((delay) => delay === 20_000)).toBe(true)

      // A changed owning pane title still triggers an immediate read while quiet.
      setState({
        ...state,
        runtimePaneTitlesByTabId: { [TAB_ID]: { 1: 'Renamed in terminal' } }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toHaveLength(2)

      // A saved title belonging to another chat still triggers an immediate read while quiet.
      const currentTab = state.tabsByWorktree[WORKTREE_ID]![0]!
      setState({
        ...state,
        tabsByWorktree: {
          ...state.tabsByWorktree,
          [WORKTREE_ID]: [
            {
              ...currentTab,
              aiVaultTitle: { agent: 'claude', sessionId: 'other-session', title: 'Stale chat' }
            }
          ]
        }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toHaveLength(3)

      // Once input wakes, the next 20 s pass resumes normal refreshes.
      inputQuiet = false
      await vi.advanceTimersByTimeAsync(20_000)
      expect(calls).toHaveLength(4)
    } finally {
      unregisterTab()
      stop()
    }
  })

  it('treats monitoring and clock-skewed paired rows as quiet after 2 minutes while keeping live working agents awake', () => {
    const working = acceptedAgentStatuses([
      [PANE_KEY, makeStatus({ state: 'working', evidenceObservedAt: BASE_NOW - 300_000 })]
    ])
    expect(areAgentsQuietForTitleRefresh(working, BASE_NOW)).toBe(false)

    const monitoringRecent = acceptedAgentStatuses([
      [
        PANE_KEY,
        makeStatus({
          state: 'working',
          workingMode: 'monitoring',
          evidenceObservedAt: BASE_NOW - TITLE_REFRESH_QUIET_MS + 1_000
        })
      ]
    ])
    expect(areAgentsQuietForTitleRefresh(monitoringRecent, BASE_NOW)).toBe(false)

    const monitoringSettled = acceptedAgentStatuses([
      [
        PANE_KEY,
        makeStatus({
          state: 'working',
          workingMode: 'monitoring',
          evidenceObservedAt: BASE_NOW - TITLE_REFRESH_QUIET_MS
        })
      ]
    ])
    expect(areAgentsQuietForTitleRefresh(monitoringSettled, BASE_NOW)).toBe(true)

    const unconfirmedWorking = acceptedAgentStatuses([
      [PANE_KEY, makeStatus({ state: 'working', restoredUnconfirmed: true })]
    ])
    expect(areAgentsQuietForTitleRefresh(unconfirmedWorking, BASE_NOW)).toBe(true)

    const pairedSkewedOld = acceptedAgentStatuses([
      [
        PANE_KEY,
        makeStatus({
          updatedAt: BASE_NOW + 600_000,
          evidenceObservedAt: BASE_NOW + 600_000,
          mirroredEvidenceReceivedAt: BASE_NOW - TITLE_REFRESH_QUIET_MS - 5_000
        })
      ]
    ])
    expect(areAgentsQuietForTitleRefresh(pairedSkewedOld, BASE_NOW)).toBe(true)

    const pairedSkewedFresh = acceptedAgentStatuses([
      [
        PANE_KEY,
        makeStatus({
          updatedAt: BASE_NOW - 600_000,
          evidenceObservedAt: BASE_NOW - 600_000,
          mirroredEvidenceReceivedAt: BASE_NOW - 30_000
        })
      ]
    ])
    expect(areAgentsQuietForTitleRefresh(pairedSkewedFresh, BASE_NOW)).toBe(false)
  })
})
