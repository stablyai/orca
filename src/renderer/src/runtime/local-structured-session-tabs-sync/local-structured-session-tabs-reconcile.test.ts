import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { setWindowOwnershipSnapshot } from '../../lib/workspace/ownership/window-ownership-client'
import { setLocalRuntimeCapabilitiesForTests } from '../hosts/capabilities/local-runtime-capabilities'
import {
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from './inventory-generation-fence'
import { applyLocalStructuredSessionTabSnapshots } from './snapshot-apply'

const WORKTREE_ID = 'repo-1::C:/Users/dev/wt-1'

function chatSnapshot(
  sessionId: string,
  snapshotVersion = 1,
  publicationEpoch = 'structured:1'
): RuntimeMobileSessionTabsResult {
  return makeSnapshot(
    [
      {
        type: 'agent-session',
        id: `agent-session:${sessionId}`,
        sessionId,
        agent: 'antigravity',
        title: 'Antigravity',
        isActive: false
      }
    ],
    {
      worktree: WORKTREE_ID,
      publicationEpoch,
      snapshotVersion,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null
    }
  )
}

function hostChat(sessionId: string, appendToGroup?: true) {
  return {
    type: 'agent-session' as const,
    id: `agent-session:${sessionId}`,
    sessionId,
    agent: 'claude' as const,
    title: sessionId,
    isActive: false,
    ...(appendToGroup ? { appendToGroup } : {})
  }
}

type LocalState = ReturnType<typeof makeState>

function applyHostChats(state: LocalState, tabs: ReturnType<typeof hostChat>[]): LocalState {
  const snapshot = makeSnapshot(tabs, {
    worktree: WORKTREE_ID,
    publicationEpoch: 'structured:1',
    snapshotVersion: 2,
    activeGroupId: 'host-group',
    activeTabId: null,
    activeTabType: null,
    tabGroups: [{ id: 'host-group', activeTabId: null, tabOrder: tabs.map((tab) => tab.id) }]
  })
  return applyLocalStructuredSessionTabSnapshots(state, [snapshot], undefined, 2)
}

/** Chats A and C placed by the window, then its terminal TERM, which the chat-scoped order hides. */
function stateWithTrailingTerminal(): LocalState {
  const state = applyLocalStructuredSessionTabSnapshots(
    makeState({ activeWorktreeId: WORKTREE_ID }),
    [
      makeSnapshot([hostChat('A'), hostChat('C')], {
        worktree: WORKTREE_ID,
        publicationEpoch: 'structured:1',
        snapshotVersion: 1,
        activeGroupId: 'host-group',
        activeTabId: null,
        activeTabType: null,
        tabGroups: [
          { id: 'host-group', activeTabId: null, tabOrder: ['agent-session:A', 'agent-session:C'] }
        ]
      })
    ],
    undefined,
    1
  )
  const tabs = state.unifiedTabsByWorktree[WORKTREE_ID] ?? []
  const [chatA] = tabs
  if (!chatA) {
    throw new Error('chat A was not mirrored')
  }
  const terminal = { ...chatA, id: 'TERM', entityId: 'TERM', contentType: 'terminal' as const }
  return {
    ...state,
    unifiedTabsByWorktree: { ...state.unifiedTabsByWorktree, [WORKTREE_ID]: [...tabs, terminal] },
    groupsByWorktree: {
      [WORKTREE_ID]: (state.groupsByWorktree[WORKTREE_ID] ?? []).map((group) => ({
        ...group,
        tabOrder: [...group.tabOrder, 'TERM']
      }))
    }
  }
}

function groupOrder(state: LocalState): string[] | undefined {
  return state.groupsByWorktree[WORKTREE_ID]?.flatMap((group) => group.tabOrder)
}

const [LOCAL_A, LOCAL_B, LOCAL_C, LOCAL_D] = ['A', 'B', 'C', 'D'].map(
  (id) => `structured-agent-session-${id}`
)

function reset(): void {
  resetWebSessionTabsSyncTestState()
  localStructuredSessionVersionByWorktree.clear()
  localStructuredSessionEpochHistoryByWorktree.clear()
  setLocalRuntimeCapabilitiesForTests(null)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
}

describe('local structured session tab sync invariants', () => {
  beforeEach(reset)
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    reset()
  })

  it('repairs a missing agent-session tab on reconciliation bumps or same-version authoritative census while skipping no-op repeats', () => {
    const apply = (
      state: ReturnType<typeof makeState>,
      version: number,
      opts: { skipVersionOnlyRepeats?: boolean; authoritative?: boolean }
    ) =>
      applyLocalStructuredSessionTabSnapshots(
        state,
        [chatSnapshot('sess-ag-1', version, 'renderer:1')],
        undefined,
        1_700_000_000_000 + version * 1000,
        opts
      )
    const applied = apply(makeState({ activeWorktreeId: WORKTREE_ID }), 1, {
      skipVersionOnlyRepeats: true
    })
    expect(applied.unifiedTabsByWorktree[WORKTREE_ID]?.map((tab) => tab.id)).toEqual([
      'structured-agent-session-sess-ag-1'
    ])

    const unchanged = apply(applied, 2, { skipVersionOnlyRepeats: true })
    expect(unchanged).toBe(applied)

    const lagged: typeof unchanged = {
      ...unchanged,
      unifiedTabsByWorktree: { ...unchanged.unifiedTabsByWorktree, [WORKTREE_ID]: [] }
    }
    expect(
      apply(lagged, 2, { skipVersionOnlyRepeats: true }).unifiedTabsByWorktree[WORKTREE_ID]
    ).toEqual([])
    expect(
      apply(lagged, 2, { authoritative: true }).unifiedTabsByWorktree[WORKTREE_ID]?.map((t) => t.id)
    ).toEqual(['structured-agent-session-sess-ag-1'])
    expect(
      apply(lagged, 3, { skipVersionOnlyRepeats: true }).unifiedTabsByWorktree[WORKTREE_ID]?.map(
        (t) => t.id
      )
    ).toEqual(['structured-agent-session-sess-ag-1'])
  })

  it('skips local workspaces owned by another window so popped-out tabs are never re-injected into main', () => {
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WORKTREE_ID)]: 'bot-2'
      }
    })
    const initial = makeState({ activeWorktreeId: null })
    const next = applyLocalStructuredSessionTabSnapshots(
      initial,
      [chatSnapshot('sess-popped-1', 1, 'renderer:1')],
      undefined,
      1_700_000_001_000,
      { framesDraw: () => false }
    )
    expect(next.unifiedTabsByWorktree[WORKTREE_ID]).toBeUndefined()
  })

  it('recovers tab delivery after a multi-second startup outage with one subscription and ignores late frames after disposal', async () => {
    vi.resetModules()
    vi.useFakeTimers()
    const { useAppStore: freshStore } = await import('../../store')
    const { startLocalStructuredSessionTabsSync: startFreshSync } = await import('./subscription')
    const prevTabs = freshStore.getState().unifiedTabsByWorktree
    freshStore.setState({ unifiedTabsByWorktree: {} })
    try {
      let emitStream: ((response: { ok: true; result: unknown }) => void) | null = null
      const unsubscribeSpy = vi.fn()
      const subscribe = vi.fn(async (_req, cb: (r: { ok: true; result: unknown }) => void) => {
        emitStream = cb
        return { unsubscribe: unsubscribeSpy }
      })
      const call = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: 'startup-transient' })
        .mockResolvedValue({ ok: true, result: { snapshots: [], authoritative: true } })
      let statusCalls = 0
      const getStatus = vi.fn(async () => {
        if (++statusCalls <= 5) {
          throw new Error('bridge-not-ready')
        }
        return { capabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY] }
      })
      vi.stubGlobal('window', { api: { runtime: { getStatus, call, subscribe } } })

      let stop = (): void => {}
      let disposed = false
      await startFreshSync({
        isDisposed: () => disposed,
        setUnsubscribe: (next) => {
          stop = next
        }
      })

      await vi.advanceTimersByTimeAsync(10_000)
      expect(subscribe).toHaveBeenCalledTimes(1)
      expect(call).toHaveBeenCalledTimes(1)
      const emit = (sessionId: string, version: number): void =>
        emitStream!({
          ok: true,
          result: {
            type: 'snapshots',
            authoritative: true,
            snapshots: [chatSnapshot(sessionId, version, 'structured:rec')]
          }
        })
      emit('sess-recovered', 1)
      expect(
        freshStore.getState().unifiedTabsByWorktree[WORKTREE_ID]?.map((tab) => tab.id)
      ).toEqual(['structured-agent-session-sess-recovered'])

      disposed = true
      stop()
      expect(unsubscribeSpy).toHaveBeenCalledTimes(1)

      emit('sess-after-dispose', 2)
      expect(
        freshStore.getState().unifiedTabsByWorktree[WORKTREE_ID]?.map((tab) => tab.id)
      ).toEqual(['structured-agent-session-sess-recovered'])
    } finally {
      freshStore.setState({ unifiedTabsByWorktree: prevTabs })
    }
  })

  it('stops probing once capabilities are definitively absent', async () => {
    vi.resetModules()
    vi.useFakeTimers()
    const { startLocalStructuredSessionTabsSync: startFreshSync } = await import('./subscription')
    const subscribe = vi.fn()
    const getStatus = vi.fn().mockResolvedValue({ capabilities: [] })
    vi.stubGlobal('window', {
      api: {
        runtime: {
          getStatus,
          call: vi.fn().mockResolvedValue({ ok: true, result: { snapshots: [] } }),
          subscribe
        }
      }
    })
    await startFreshSync({ isDisposed: () => false, setUnsubscribe: () => {} })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(subscribe).not.toHaveBeenCalled()
    expect(getStatus).toHaveBeenCalledTimes(1)
  })
})

describe('host-appended chat placement', () => {
  beforeEach(reset)
  afterEach(reset)

  it('puts an unplaced chat after the trailing terminal', () => {
    const state = applyHostChats(stateWithTrailingTerminal(), [
      hostChat('A'),
      hostChat('C'),
      hostChat('B', true),
      hostChat('D', true)
    ])
    expect(groupOrder(state)).toEqual([LOCAL_A, LOCAL_C, 'TERM', LOCAL_B, LOCAL_D])
  })

  it('puts an unmarked chat after its host predecessor', () => {
    const state = applyHostChats(stateWithTrailingTerminal(), [
      hostChat('A'),
      hostChat('C'),
      hostChat('B')
    ])
    expect(groupOrder(state)).toEqual([LOCAL_A, LOCAL_C, LOCAL_B, 'TERM'])
  })
})
