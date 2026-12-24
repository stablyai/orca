import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makePaneKey, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  forgetAgentPaneAuthorityAliasesByTabIds,
  transferAgentPaneAuthorityAlias
} from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import * as hookNotifications from '../../../components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { registerAgentStatusIpcBridge } from './agent-status-ipc-bridge'

const STALE = makePaneKey('tab-r', '11111111-1111-4111-8111-111111111111')
const STALE_2 = makePaneKey('tab-r', '55555555-5555-4555-8555-555555555555')
const KEPT = makePaneKey('tab-r', '22222222-2222-4222-8222-222222222222')
const INFLIGHT = makePaneKey('tab-r', '33333333-3333-4333-8333-333333333333')
const REMOTE = makePaneKey('tab-ssh', '44444444-4444-4444-8444-444444444444')
const WSL = makePaneKey('tab-wsl', '66666666-6666-4666-8666-666666666666')
const MOVED_FROM = makePaneKey('tab-r', '77777777-7777-4777-8777-777777777777')
const MOVED_TO = makePaneKey('tab-r', '88888888-8888-4888-8888-888888888888')
const STRUCTURED = 'chat:session-1'

describe('agent-status-ipc-bridge backend reconnect recovery', () => {
  const initial = useAppStore.getInitialState()
  const unsubs: (() => void)[] = []
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    unsubs.splice(0).forEach((u) => u())
    forgetAgentPaneAuthorityAliasesByTabIds([
      'tab-r',
      'tab-move-from-1',
      'tab-move-to-1',
      'tab-move-from-2',
      'tab-move-to-2'
    ])
    useAppStore.setState(initial)
  })

  it('rearms snapshot pull on new backend incarnation and prunes only missing local rows', async () => {
    let onSetCb: ((data: AgentStatusIpcPayload) => void) | null = null
    let onReadyCb: ((inc: string) => void) | null = null
    const getSnapshot = vi.fn<() => Promise<AgentStatusIpcPayload[]>>(async () => [])
    useAppStore.setState({
      ...initial,
      workspaceSessionReady: true,
      folderWorkspaces: [
        makeFolderWorkspace({ id: 'rf', connectionId: 'ssh:host-1' }),
        makeFolderWorkspace({ id: 'wf', connectionId: 'wsl:Ubuntu' })
      ],
      tabsByWorktree: {
        'wt-r': [makeTab({ id: 'tab-r', worktreeId: 'wt-r' })],
        'folder:rf': [makeTab({ id: 'tab-ssh', worktreeId: 'folder:rf' })],
        'folder:wf': [makeTab({ id: 'tab-wsl', worktreeId: 'folder:wf' })]
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test installs only the window.api members the bridge reads.
    ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
      api: {
        agentStatus: {
          onSet: (cb: (data: AgentStatusIpcPayload) => void) => ((onSetCb = cb), () => {}),
          onClear: () => () => {},
          getSnapshot,
          getMigrationUnsupportedSnapshot: async () => [],
          onBackendReady: (cb: (inc: string) => void) => ((onReadyCb = cb), () => {})
        }
      }
    }
    const bridge = registerAgentStatusIpcBridge(unsubs)
    try {
      await Promise.resolve()
      expect(getSnapshot).toHaveBeenCalledTimes(1)
      const now = 1_700_000_000_000
      const s = useAppStore.getState()
      const timing = { updatedAt: now, stateStartedAt: now }
      const base = { state: 'working' as const, agentType: 'claude' as const, prompt: '' }
      for (const [k, wt, tab, conn, structured] of [
        [STALE, 'wt-r', 'tab-r', null],
        [STALE_2, 'wt-r', 'tab-r', null],
        [KEPT, 'wt-r', 'tab-r', null],
        [MOVED_TO, 'wt-r', 'tab-r', null],
        [REMOTE, 'folder:rf', 'tab-ssh', 'ssh:host-1'],
        [WSL, 'folder:wf', 'tab-wsl', 'wsl:Ubuntu'],
        [STRUCTURED, 'wt-r', undefined, null, true]
      ] as const) {
        s.setAgentStatus(
          k,
          base,
          undefined,
          timing,
          { worktreeId: wt, tabId: tab, connectionId: conn },
          structured ? { structuredHostOwned: true } : undefined
        )
      }

      const deferred = Promise.withResolvers<AgentStatusIpcPayload[]>()
      getSnapshot.mockImplementationOnce(() => deferred.promise)
      onReadyCb!('inc-2')
      expect(getSnapshot).toHaveBeenCalledTimes(2)
      const baseRow = {
        tabId: 'tab-r',
        worktreeId: 'wt-r',
        connectionId: null,
        ...base,
        receivedAt: now,
        stateStartedAt: now
      }
      onSetCb!({ ...baseRow, paneKey: INFLIGHT, receivedAt: now + 100 })
      // Pane moves while the snapshot is pending; the snapshot still names the old key.
      transferAgentPaneAuthorityAlias({ fromPaneKey: MOVED_FROM, toPaneKey: MOVED_TO })
      let pruneCommits = 0
      const unsubCount = useAppStore.subscribe(() => {
        pruneCommits += 1
      })
      deferred.resolve([
        { ...baseRow, paneKey: KEPT, state: 'done' },
        { ...baseRow, paneKey: MOVED_FROM }
      ])
      await Promise.resolve()
      await Promise.resolve()
      unsubCount()

      // 1 commit for applyAgentStatusBatch + 1 batched commit for removeAgentStatuses (not K commits).
      expect(pruneCommits).toBe(2)
      const rows = useAppStore.getState().agentStatusByPaneKey
      expect([
        rows.has(STALE),
        rows.has(STALE_2),
        rows.get(KEPT)?.state,
        rows.has(MOVED_TO),
        rows.has(INFLIGHT),
        rows.has(REMOTE),
        rows.has(WSL),
        rows.has(STRUCTURED)
      ]).toEqual([false, false, 'done', true, true, true, true, true])
      onReadyCb!('inc-2')
      expect(getSnapshot).toHaveBeenCalledTimes(2)
      onReadyCb!('inc-3')
      expect(getSnapshot).toHaveBeenCalledTimes(3)
    } finally {
      bridge.disposeAsyncState()
      bridge.unsubscribeStore()
    }
  })

  function installOwnerBridge(
    ownerRows: Map<string, AgentStatusIpcPayload>,
    ownerAliases = new Map<string, string>()
  ) {
    let onSetCb: ((data: AgentStatusIpcPayload) => void) | null = null
    let onClearCb: ((data: AgentStatusClearIpcPayload) => void) | null = null
    const snapshotImpl = (options?: { tabIds?: readonly string[] }): AgentStatusIpcPayload[] => {
      if (!options?.tabIds) {
        return [...ownerRows.values()]
      }
      const asked = new Set(options.tabIds)
      const matched = new Set<string>()
      for (const paneKey of ownerRows.keys()) {
        const tabId = parsePaneKey(paneKey)?.tabId
        if (tabId && asked.has(tabId)) {
          matched.add(paneKey)
        }
      }
      for (const [legacyKey, stableKey] of ownerAliases) {
        const tabId = parsePaneKey(legacyKey)?.tabId
        if (tabId && asked.has(tabId) && ownerRows.has(stableKey)) {
          matched.add(stableKey)
        }
      }
      return [...matched].flatMap((key) => {
        const row = ownerRows.get(key)
        return row ? [row] : []
      })
    }
    const getSnapshot = vi.fn(async (options?: { tabIds?: readonly string[] }) =>
      snapshotImpl(options)
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test installs only the window.api members the bridge reads.
    ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
      api: {
        agentStatus: {
          onSet: (cb: (data: AgentStatusIpcPayload) => void) => ((onSetCb = cb), () => {}),
          onClear: (cb: (data: AgentStatusClearIpcPayload) => void) => ((onClearCb = cb), () => {}),
          getSnapshot,
          getMigrationUnsupportedSnapshot: async () => [],
          onBackendReady: () => () => {}
        }
      }
    }
    const bridge = registerAgentStatusIpcBridge(unsubs)
    return {
      bridge,
      getSnapshot,
      snapshotImpl,
      emitSet: (row: AgentStatusIpcPayload) => {
        ownerRows.set(row.paneKey, row)
        onSetCb!(row)
      },
      emitClear: (clear: AgentStatusClearIpcPayload) => onClearCb!(clear)
    }
  }

  const flushMicrotasks = async (turns = 4): Promise<void> => {
    for (let i = 0; i < turns; i += 1) {
      await Promise.resolve()
    }
  }

  const uuidFor = (index: number): string =>
    `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`

  it('reconciles 101 and 733 unloaded panes across bulk, one-by-one, late, and layoutless loads', async () => {
    vi.useFakeTimers()
    const baseTime = 1_700_000_000_000
    vi.setSystemTime(baseTime)

    const runScenario = async (
      count: number,
      mode: 'bulk-layoutless' | 'one-by-one-and-late' | 'bulk-with-layout'
    ) => {
      useAppStore.setState({ ...initial, workspaceSessionReady: true })
      const ownerRows = new Map<string, AgentStatusIpcPayload>()
      const { bridge, getSnapshot, emitSet } = installOwnerBridge(ownerRows)
      try {
        await flushMicrotasks()
        const panes = Array.from({ length: count }, (_, i) => {
          const tabId = `tab-${mode}-${i}`
          const leafId = uuidFor(i + 1)
          const paneKey = makePaneKey(tabId, leafId)
          const state =
            mode === 'bulk-with-layout'
              ? ('working' as const)
              : (['working', 'waiting', 'done'] as const)[i % 3]!
          return {
            tabId,
            leafId,
            paneKey,
            worktreeId: `wt-${i}`,
            row: {
              paneKey,
              tabId,
              worktreeId: `wt-${i}`,
              connectionId: null,
              state,
              agentType: 'claude' as const,
              prompt: `task-${i}`,
              receivedAt: baseTime + i,
              stateStartedAt: baseTime + i
            } satisfies AgentStatusIpcPayload
          }
        })
        for (const pane of panes) {
          emitSet(pane.row)
        }
        vi.advanceTimersByTime(50)
        expect(useAppStore.getState().agentStatusByPaneKey.size).toBe(0)

        if (mode === 'one-by-one-and-late') {
          for (let i = 0; i < count - 1; i += 1) {
            const pane = panes[i]!
            const s = useAppStore.getState()
            useAppStore.setState({
              tabsByWorktree: {
                ...s.tabsByWorktree,
                [pane.worktreeId]: [makeTab({ id: pane.tabId, worktreeId: pane.worktreeId })]
              },
              terminalLayoutsByTabId: {
                ...s.terminalLayoutsByTabId,
                [pane.tabId]: {
                  root: { type: 'leaf', leafId: pane.leafId },
                  activeLeafId: pane.leafId,
                  expandedLeafId: null
                }
              }
            })
            await flushMicrotasks()
          }
          // Last pane loads 20 s after reporting (well past the old 15 s TTL).
          vi.setSystemTime(baseTime + 20_000)
          const last = panes[count - 1]!
          const s = useAppStore.getState()
          useAppStore.setState({
            tabsByWorktree: {
              ...s.tabsByWorktree,
              [last.worktreeId]: [makeTab({ id: last.tabId, worktreeId: last.worktreeId })]
            }
          })
          await flushMicrotasks()
        } else {
          const tabsByWorktree: Record<string, ReturnType<typeof makeTab>[]> = {}
          const terminalLayoutsByTabId: typeof initial.terminalLayoutsByTabId = {}
          for (const pane of panes) {
            tabsByWorktree[pane.worktreeId] = [
              makeTab({ id: pane.tabId, worktreeId: pane.worktreeId })
            ]
            if (mode === 'bulk-with-layout') {
              terminalLayoutsByTabId[pane.tabId] = {
                root: { type: 'leaf', leafId: pane.leafId },
                activeLeafId: pane.leafId,
                expandedLeafId: null
              }
            }
          }
          useAppStore.setState({ tabsByWorktree, terminalLayoutsByTabId })
          await flushMicrotasks()
        }

        const statuses = useAppStore.getState().agentStatusByPaneKey
        expect(statuses.size).toBe(count)
        for (const pane of panes) {
          const actual = statuses.get(pane.paneKey)
          expect(actual?.state).toBe(pane.row.state)
          expect(actual?.prompt).toBe(pane.row.prompt)
        }
        expect(getSnapshot).toHaveBeenCalled()
      } finally {
        bridge.disposeAsyncState()
        bridge.unsubscribeStore()
      }
    }

    await runScenario(101, 'bulk-layoutless')
    await runScenario(101, 'one-by-one-and-late')
    await runScenario(733, 'bulk-with-layout')
  })

  it('lets a same-ms push, clear, refused resume, and pane move win during an owner read', async () => {
    vi.useFakeTimers()
    const now = 1_700_000_000_000
    vi.setSystemTime(now)
    useAppStore.setState({ ...initial, workspaceSessionReady: true })

    const ownerRows = new Map<string, AgentStatusIpcPayload>()
    const ownerAliases = new Map<string, string>()
    const { bridge, getSnapshot, snapshotImpl, emitSet, emitClear } = installOwnerBridge(
      ownerRows,
      ownerAliases
    )
    try {
      await flushMicrotasks()
      const pPush = makePaneKey('tab-push', uuidFor(10))
      const pClear = makePaneKey('tab-clear', uuidFor(11))
      const pRefused = makePaneKey('tab-refused', uuidFor(12))
      const base = {
        worktreeId: 'wt-race',
        connectionId: null,
        agentType: 'claude' as const,
        prompt: 'old',
        receivedAt: now,
        stateStartedAt: now
      }
      emitSet({ ...base, paneKey: pPush, tabId: 'tab-push', state: 'working' })
      emitSet({ ...base, paneKey: pClear, tabId: 'tab-clear', state: 'working' })
      emitSet({ ...base, paneKey: pRefused, tabId: 'tab-refused', state: 'working' })
      vi.advanceTimersByTime(50)

      const deferred = Promise.withResolvers<AgentStatusIpcPayload[]>()
      const staleSnapshot = snapshotImpl({ tabIds: ['tab-push', 'tab-clear', 'tab-refused'] })
      getSnapshot.mockImplementationOnce(() => deferred.promise)

      useAppStore.setState({
        tabsByWorktree: {
          'wt-race': [
            makeTab({ id: 'tab-push', worktreeId: 'wt-race' }),
            makeTab({ id: 'tab-clear', worktreeId: 'wt-race' }),
            makeTab({ id: 'tab-refused', worktreeId: 'wt-race' })
          ]
        }
      })
      await Promise.resolve()

      // Same-millisecond newer push (inside 33 ms burst window after an applied leading edge).
      emitSet({ ...base, paneKey: pPush, tabId: 'tab-push', state: 'done', prompt: 'new' })
      // Plain clear removes from owner and renderer during the read.
      ownerRows.delete(pClear)
      emitClear({ paneKey: pClear, statusUnavailable: true })
      // Refused resume replaces/clears the stale row on the owner during the read.
      ownerRows.delete(pRefused)
      emitClear({
        paneKey: pRefused,
        refusedResume: {
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'sess-refused' },
          expectedStatus: { paneKey: pRefused, receivedAt: now, stateStartedAt: now }
        }
      })

      deferred.resolve(staleSnapshot)
      await flushMicrotasks(8)
      vi.advanceTimersByTime(50)

      const rows = useAppStore.getState().agentStatusByPaneKey
      expect(rows.get(pPush)?.state).toBe('done')
      expect(rows.get(pPush)?.prompt).toBe('new')
      expect(rows.has(pClear)).toBe(false)
      expect(rows.has(pRefused)).toBe(false)

      // Pane move order A: owner processed move BEFORE the read.
      const moveFrom1 = makePaneKey('tab-move-from-1', uuidFor(21))
      const moveTo1 = makePaneKey('tab-move-to-1', uuidFor(22))
      emitSet({ ...base, paneKey: moveFrom1, tabId: 'tab-move-from-1', state: 'waiting' })
      transferAgentPaneAuthorityAlias({ fromPaneKey: moveFrom1, toPaneKey: moveTo1 })
      ownerRows.delete(moveFrom1)
      ownerRows.set(moveTo1, {
        ...base,
        paneKey: moveTo1,
        tabId: 'tab-move-to-1',
        state: 'waiting'
      })
      ownerAliases.set(moveFrom1, moveTo1)

      // Pane move order B: owner has NOT processed move yet when the read runs.
      const moveFrom2 = makePaneKey('tab-move-from-2', uuidFor(23))
      const moveTo2 = makePaneKey('tab-move-to-2', uuidFor(24))
      emitSet({ ...base, paneKey: moveFrom2, tabId: 'tab-move-from-2', state: 'blocked' })
      transferAgentPaneAuthorityAlias({ fromPaneKey: moveFrom2, toPaneKey: moveTo2 })

      vi.advanceTimersByTime(50)
      useAppStore.setState({
        tabsByWorktree: {
          ...useAppStore.getState().tabsByWorktree,
          'wt-move': [
            makeTab({ id: 'tab-move-to-1', worktreeId: 'wt-move' }),
            makeTab({ id: 'tab-move-to-2', worktreeId: 'wt-move' })
          ]
        }
      })
      await flushMicrotasks(6)

      const afterMove = useAppStore.getState().agentStatusByPaneKey
      expect(afterMove.get(moveTo1)?.state).toBe('waiting')
      expect(afterMove.get(moveTo2)?.state).toBe('blocked')
    } finally {
      bridge.disposeAsyncState()
      bridge.unsubscribeStore()
    }
  })

  it('announces once when a new pane starts and finishes before its tab exists, and stays silent on late loads', async () => {
    vi.useFakeTimers()
    const baseTime = 1_700_000_000_000
    vi.setSystemTime(baseTime)
    useAppStore.setState({ ...initial, workspaceSessionReady: true })

    const observeSpy = vi.spyOn(hookNotifications, 'observeAgentHookCompletionForNotification')
    const ownerRows = new Map<string, AgentStatusIpcPayload>()
    const { bridge, emitSet } = installOwnerBridge(ownerRows)
    try {
      await flushMicrotasks()
      const freshPane = makePaneKey('tab-alert-fresh', uuidFor(31))
      const latePane = makePaneKey('tab-alert-late', uuidFor(32))
      const base = {
        worktreeId: 'wt-alert',
        connectionId: null,
        agentType: 'claude' as const,
        prompt: 'build'
      }
      // Both panes start and finish before their tabs exist.
      emitSet({
        ...base,
        paneKey: freshPane,
        tabId: 'tab-alert-fresh',
        state: 'working',
        receivedAt: baseTime,
        stateStartedAt: baseTime
      })
      emitSet({
        ...base,
        paneKey: freshPane,
        tabId: 'tab-alert-fresh',
        state: 'done',
        receivedAt: baseTime + 500,
        stateStartedAt: baseTime + 500
      })
      emitSet({
        ...base,
        paneKey: latePane,
        tabId: 'tab-alert-late',
        state: 'working',
        receivedAt: baseTime,
        stateStartedAt: baseTime
      })
      emitSet({
        ...base,
        paneKey: latePane,
        tabId: 'tab-alert-late',
        state: 'done',
        receivedAt: baseTime + 500,
        stateStartedAt: baseTime + 500
      })
      vi.advanceTimersByTime(100)

      // Fresh pane's tab loads 1 s later: announces once (not seedOnly).
      vi.setSystemTime(baseTime + 1_500)
      useAppStore.setState({
        tabsByWorktree: {
          'wt-alert': [makeTab({ id: 'tab-alert-fresh', worktreeId: 'wt-alert' })]
        }
      })
      await flushMicrotasks(6)
      const freshDoneCalls = observeSpy.mock.calls.filter(
        ([arg]) => arg.paneKey === freshPane && arg.payload.state === 'done'
      )
      expect(freshDoneCalls).toHaveLength(1)
      expect(freshDoneCalls[0]?.[0].seedOnly).not.toBe(true)

      // Late pane's tab loads 20 s later (> 15 s): silent replay, announces nothing.
      vi.setSystemTime(baseTime + 20_500)
      useAppStore.setState({
        tabsByWorktree: {
          'wt-alert': [
            makeTab({ id: 'tab-alert-fresh', worktreeId: 'wt-alert' }),
            makeTab({ id: 'tab-alert-late', worktreeId: 'wt-alert' })
          ]
        }
      })
      await flushMicrotasks(6)
      const lateDoneCalls = observeSpy.mock.calls.filter(
        ([arg]) => arg.paneKey === latePane && arg.payload.state === 'done'
      )
      expect(lateDoneCalls).toHaveLength(0)
      expect(useAppStore.getState().agentStatusByPaneKey.get(latePane)?.state).toBe('done')
    } finally {
      bridge.disposeAsyncState()
      bridge.unsubscribeStore()
    }
  })

  it('re-reads a dropped finished terminal past 500 when its workspace is opened', async () => {
    const baseTime = 1_700_000_000_000
    const tabsByWorktree: Record<string, ReturnType<typeof makeTab>[]> = {}
    const ownerRows = new Map<string, AgentStatusIpcPayload>()
    for (let i = 0; i < 510; i += 1) {
      const worktreeId = `wt-cap-${i}`
      const tabId = `tab-cap-${i}`
      const paneKey = makePaneKey(tabId, uuidFor(9000 + i))
      tabsByWorktree[worktreeId] = [makeTab({ id: tabId, worktreeId })]
      ownerRows.set(paneKey, {
        paneKey,
        tabId,
        worktreeId,
        connectionId: null,
        state: 'done',
        agentType: 'claude',
        prompt: `finished-${i}`,
        receivedAt: baseTime + i,
        stateStartedAt: baseTime + i
      })
    }
    useAppStore.setState({
      ...initial,
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: 'wt-cap-509',
      tabsByWorktree
    })
    const { bridge } = installOwnerBridge(ownerRows)
    try {
      await flushMicrotasks(6)
      const evictedKey = makePaneKey('tab-cap-0', uuidFor(9000))
      expect(useAppStore.getState().agentStatusByPaneKey.size).toBe(500)
      expect(useAppStore.getState().agentStatusByPaneKey.has(evictedKey)).toBe(false)

      // Opening the dropped workspace re-reads its terminal from the owner.
      useAppStore.setState({ activeView: 'terminal', activeWorktreeId: 'wt-cap-0' })
      await flushMicrotasks(6)
      expect(useAppStore.getState().agentStatusByPaneKey.get(evictedKey)?.state).toBe('done')
      expect(useAppStore.getState().agentStatusByPaneKey.get(evictedKey)?.prompt).toBe('finished-0')
    } finally {
      bridge.disposeAsyncState()
      bridge.unsubscribeStore()
    }
  })
})
