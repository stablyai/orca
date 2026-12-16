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
import {
  applyLocalStructuredSessionTabSnapshots,
  applyStructuredSessionTabSnapshots
} from './snapshot-apply'
import { useAppStore } from '../../store'
import { editorPlacementIndex } from '../../store/slices/editor/tabs/workspace-editor-files'
import { patchTab, patchTabLabels } from '../../store/slices/tabs/tab-group-state'
import { readTabMapChanges } from '../../store/record-transitions/keyed-record-change-reads'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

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

function drawnChatTab(worktreeId: string, sessionId: string, overrides: Partial<Tab> = {}): Tab {
  return {
    id: `tab-${sessionId}`,
    entityId: sessionId,
    groupId: `group-${worktreeId}`,
    worktreeId,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    contentType: 'agent-session',
    agentSessionAgent: 'codex',
    label: `Old ${sessionId}`,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...overrides
  }
}

describe('batched drawn chat label updates', () => {
  beforeEach(reset)
  afterEach(reset)

  it('applies N drawn chat label changes in one store update and one editorPlacementIndex rebuild while preserving custom labels and layout ownership', () => {
    const wt1 = 'repo-1::/tmp/wt-batch-1'
    const wt2 = 'repo-1::/tmp/wt-batch-2'
    const wtUntouched = 'repo-1::/tmp/wt-batch-untouched'
    const beforeTabsByWorktree: Record<string, Tab[]> = {
      [wt1]: [
        drawnChatTab(wt1, 's1', { label: 'Stale 1' }),
        drawnChatTab(wt1, 's2', {
          label: 'Stale 2',
          customLabel: 'User Custom Name',
          sortOrder: 1
        }),
        drawnChatTab(wt1, 's-same', { label: 'Already Current', sortOrder: 2 }),
        {
          ...drawnChatTab(wt1, 'ed1', { label: 'README.md', sortOrder: 3 }),
          contentType: 'editor'
        }
      ],
      [wt2]: [
        drawnChatTab(wt2, 's3', { label: 'Stale 3' }),
        drawnChatTab(wt2, 's4', { label: 'Stale 4', sortOrder: 1 })
      ],
      [wtUntouched]: [drawnChatTab(wtUntouched, 's-untouched', { label: 'Untouched' })]
    }

    const previousState = useAppStore.getState()
    useAppStore.setState({
      unifiedTabsByWorktree: beforeTabsByWorktree,
      groupsByWorktree: {
        [wt1]: [
          {
            id: `group-${wt1}`,
            worktreeId: wt1,
            activeTabId: 'tab-s1',
            tabOrder: ['tab-s1', 'tab-s2', 'tab-s-same', 'tab-ed1']
          }
        ],
        [wt2]: [
          {
            id: `group-${wt2}`,
            worktreeId: wt2,
            activeTabId: 'tab-s3',
            tabOrder: ['tab-s3', 'tab-s4']
          }
        ],
        [wtUntouched]: [
          {
            id: `group-${wtUntouched}`,
            worktreeId: wtUntouched,
            activeTabId: 'tab-s-untouched',
            tabOrder: ['tab-s-untouched']
          }
        ]
      }
    })

    const snapshots: RuntimeMobileSessionTabsResult[] = [
      makeSnapshot(
        [
          {
            type: 'agent-session',
            id: 'agent-session:s1',
            sessionId: 's1',
            agent: 'codex',
            title: 'Fresh 1',
            isActive: false
          },
          {
            type: 'agent-session',
            id: 'agent-session:s2',
            sessionId: 's2',
            agent: 'codex',
            title: 'Fresh 2',
            isActive: false
          },
          {
            type: 'agent-session',
            id: 'agent-session:s-same',
            sessionId: 's-same',
            agent: 'codex',
            title: 'Already Current',
            isActive: false
          },
          // Unplaced in main's frame: must not be injected into a drawn workspace.
          {
            type: 'agent-session',
            id: 'agent-session:s-unplaced',
            sessionId: 's-unplaced',
            agent: 'codex',
            title: 'Not Drawn',
            isActive: false
          }
        ],
        {
          worktree: wt1,
          publicationEpoch: 'structured:1',
          snapshotVersion: 1,
          activeGroupId: null,
          activeTabId: null,
          activeTabType: null
        }
      ),
      makeSnapshot(
        [
          {
            type: 'agent-session',
            id: 'agent-session:s3',
            sessionId: 's3',
            agent: 'codex',
            title: 'Fresh 3',
            isActive: false
          },
          {
            type: 'agent-session',
            id: 'agent-session:s4',
            sessionId: 's4',
            agent: 'codex',
            title: 'Fresh 4',
            isActive: false
          }
        ],
        {
          worktree: wt2,
          publicationEpoch: 'structured:1',
          snapshotVersion: 1,
          activeGroupId: null,
          activeTabId: null,
          activeTabType: null
        }
      ),
      makeSnapshot(
        [
          {
            type: 'agent-session',
            id: 'agent-session:s-untouched',
            sessionId: 's-untouched',
            agent: 'codex',
            title: 'Untouched',
            isActive: false
          }
        ],
        {
          worktree: wtUntouched,
          publicationEpoch: 'structured:1',
          snapshotVersion: 1,
          activeGroupId: null,
          activeTabId: null,
          activeTabType: null
        }
      )
    ]

    let tabMapUpdates = 0
    const rebuiltIndexes = new Set<ReturnType<typeof editorPlacementIndex>>()
    const initialIndex = editorPlacementIndex(useAppStore.getState().unifiedTabsByWorktree)
    const unsubscribe = useAppStore.subscribe((state, prev) => {
      if (state.unifiedTabsByWorktree !== prev.unifiedTabsByWorktree) {
        tabMapUpdates += 1
        rebuiltIndexes.add(editorPlacementIndex(state.unifiedTabsByWorktree))
      }
    })

    try {
      const beforeApplyTabs = useAppStore.getState().unifiedTabsByWorktree
      applyStructuredSessionTabSnapshots(snapshots)

      expect(tabMapUpdates).toBe(1)
      expect(rebuiltIndexes.size).toBe(1)
      expect(rebuiltIndexes.has(initialIndex)).toBe(false)

      const afterTabs = useAppStore.getState().unifiedTabsByWorktree
      expect(afterTabs[wtUntouched]).toBe(beforeApplyTabs[wtUntouched])
      expect(
        afterTabs[wt1]?.map((tab) => ({
          id: tab.id,
          label: tab.label,
          customLabel: tab.customLabel
        }))
      ).toEqual([
        { id: 'tab-s1', label: 'Fresh 1', customLabel: null },
        { id: 'tab-s2', label: 'Fresh 2', customLabel: 'User Custom Name' },
        { id: 'tab-s-same', label: 'Already Current', customLabel: null },
        { id: 'tab-ed1', label: 'README.md', customLabel: null }
      ])
      expect(afterTabs[wt2]?.map((tab) => ({ id: tab.id, label: tab.label }))).toEqual([
        { id: 'tab-s3', label: 'Fresh 3' },
        { id: 'tab-s4', label: 'Fresh 4' }
      ])
      expect(readTabMapChanges(afterTabs, beforeApplyTabs)).toEqual({
        kind: 'addressed',
        workspaceIds: new Set([wt1, wt2]),
        tabIds: new Set(['tab-s1', 'tab-s2', 'tab-s3', 'tab-s4']),
        workspaceSetChanged: false,
        addedWorkspaceIds: [],
        deletedWorkspaceIds: new Set()
      })

      // Re-applying with no further label drift emits zero store updates.
      applyStructuredSessionTabSnapshots(
        snapshots.map((snapshot) => ({ ...snapshot, snapshotVersion: 2 }))
      )
      expect(tabMapUpdates).toBe(1)
    } finally {
      unsubscribe()
      useAppStore.setState({
        unifiedTabsByWorktree: previousState.unifiedTabsByWorktree,
        groupsByWorktree: previousState.groupsByWorktree
      })
    }
  })

  it('patchTabLabels matches sequential patchTab across hints, duplicates, moved tabs, missing tabs and no-ops', () => {
    const wt1 = 'repo-1::/tmp/wt-p1'
    const wt2 = 'repo-1::/tmp/wt-p2'
    const wt3 = 'repo-1::/tmp/wt-p3'
    const base: Record<string, Tab[]> = {
      [wt1]: [
        drawnChatTab(wt1, 'a', { label: 'A0' }),
        drawnChatTab(wt1, 'b', { label: 'B0', customLabel: 'Keep me' })
      ],
      [wt2]: [drawnChatTab(wt2, 'c', { label: 'C0' }), drawnChatTab(wt2, 'd', { label: 'D0' })],
      [wt3]: [drawnChatTab(wt3, 'e', { label: 'E0' })]
    }
    const updates = [
      { worktreeId: wt1, tabId: 'tab-a', label: 'A1' },
      { worktreeId: wt1, tabId: 'tab-a', label: 'A2' },
      { worktreeId: wt1, tabId: 'tab-b', label: 'B1' },
      // Stale workspace hint: tab-c actually lives in wt2.
      { worktreeId: wt1, tabId: 'tab-c', label: 'C1' },
      // Unhinted update whose second entry reverts to its original label.
      { tabId: 'tab-d', label: 'D1' },
      { tabId: 'tab-d', label: 'D0' },
      // Missing tab id.
      { worktreeId: wt2, tabId: 'tab-missing', label: 'Gone' }
    ]

    const batched = patchTabLabels(base, updates)
    let sequential = base
    for (const { tabId, label } of updates) {
      sequential = patchTab(sequential, tabId, { label })?.unifiedTabsByWorktree ?? sequential
    }

    expect(batched).not.toBeNull()
    expect(batched?.unifiedTabsByWorktree).toEqual(sequential)
    expect(batched?.unifiedTabsByWorktree[wt3]).toBe(base[wt3])
    expect(batched?.unifiedTabsByWorktree[wt1]?.[1]?.customLabel).toBe('Keep me')
    expect(patchTabLabels(base, [{ worktreeId: wt1, tabId: 'tab-a', label: 'A0' }])).toBeNull()
  })
})
