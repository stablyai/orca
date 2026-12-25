import { afterEach, describe, expect, it, vi } from 'vitest'
const dispatched = vi.hoisted((): { paneKey: string; state?: string }[] => [])
vi.mock('../../../components/terminal-pane/notifications/dispatch-terminal-notification', () => ({
  dispatchTerminalNotification: (
    _wt: string,
    event: {
      paneKey: string
      agentStatusSnapshot?: { state?: string }
      onDispatchResult?: (result: { delivered: boolean }) => void
    }
  ) => {
    dispatched.push({ paneKey: event.paneKey, state: event.agentStatusSnapshot?.state })
    event.onDispatchResult?.({ delivered: true })
  }
}))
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
import { resetAgentHookCompletionNotificationCoordinators } from '../../../components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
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
    unsubs.splice(0).forEach((u) => u())
    forgetAgentPaneAuthorityAliasesByTabIds(['tab-r'])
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
})

describe('agent-status-ipc-bridge missed panes', () => {
  const initial = useAppStore.getInitialState()
  const T = 1_700_000_000_000
  const leaf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const makeRow = (
    paneKey: string,
    state: 'working' | 'waiting' | 'done',
    at = T
  ): AgentStatusIpcPayload => ({
    paneKey,
    tabId: parsePaneKey(paneKey)!.tabId,
    worktreeId: 'wt-m',
    connectionId: null,
    state,
    agentType: 'claude',
    prompt: 'p',
    receivedAt: at,
    stateStartedAt: at
  })
  const flushMicro = async () => {
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve()
    }
  }
  const setTabs = (ids: string[]) =>
    useAppStore.setState({
      tabsByWorktree: { 'wt-m': ids.map((id) => makeTab({ id, worktreeId: 'wt-m' })) }
    })
  const setupBridge = () => {
    vi.useFakeTimers()
    vi.setSystemTime(T)
    dispatched.length = 0
    useAppStore.setState({
      ...initial,
      workspaceSessionReady: true,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test populates only the notification flags read by the completion coordinator.
      settings: {
        notifications: { enabled: true, agentTaskComplete: true }
      } as typeof initial.settings
    })
    resetAgentHookCompletionNotificationCoordinators()
    const owner = new Map<string, AgentStatusIpcPayload>()
    const ownerMoves = new Map<string, string>()
    let onSet!: (data: AgentStatusIpcPayload) => void
    let onClear!: (data: AgentStatusClearIpcPayload) => void
    let onReady!: (inc: string) => void
    const getSnapshot = vi.fn(async (paneKeys?: readonly string[]) => {
      if (!Array.isArray(paneKeys)) {
        return [...owner.values()]
      }
      const wanted = new Set(paneKeys.map((k) => ownerMoves.get(k) ?? k))
      return [...owner.values()].filter((row) => wanted.has(row.paneKey))
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test installs only the window.api members the bridge reads.
    ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
      api: {
        agentStatus: {
          onSet: (cb: (data: AgentStatusIpcPayload) => void) => ((onSet = cb), () => {}),
          onClear: (cb: (data: AgentStatusClearIpcPayload) => void) => ((onClear = cb), () => {}),
          getSnapshot,
          getMigrationUnsupportedSnapshot: async () => [],
          onBackendReady: (cb: (inc: string) => void) => ((onReady = cb), () => {})
        }
      }
    }
    const bridge = registerAgentStatusIpcBridge([])
    const push = (row: AgentStatusIpcPayload) => (owner.set(row.paneKey, row), onSet(row))
    const done = () => (bridge.disposeAsyncState(), bridge.unsubscribeStore())
    return {
      owner,
      ownerMoves,
      getSnapshot,
      push,
      clear: (d: AgentStatusClearIpcPayload) => onClear(d),
      ready: (i: string) => onReady(i),
      done
    }
  }

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    forgetAgentPaneAuthorityAliasesByTabIds([
      'm-from1',
      'm-to1',
      'm-from2',
      'm-to2',
      'm-omp-from',
      'm-omp-to'
    ])
    useAppStore.setState(initial)
  })

  it('reconciles 101 unloaded panes together and after a minute with no read alerts', async () => {
    for (const afterMinute of [false, true]) {
      const env = setupBridge()
      try {
        await flushMicro()
        const keys = Array.from({ length: 101 }, (_, i) => makePaneKey(`mt-${i}`, leaf(i + 1)))
        keys.forEach((key) => env.push(makeRow(key, 'waiting', T)))
        await vi.advanceTimersByTimeAsync(afterMinute ? 60_000 : 100)
        await flushMicro()
        setTabs(keys.map((_, i) => `mt-${i}`))
        await vi.advanceTimersByTimeAsync(1000)
        await flushMicro()
        const rows = useAppStore.getState().agentStatusByPaneKey
        expect(keys.every((key) => rows.get(key)?.state === 'waiting')).toBe(true)
        expect(dispatched.filter((d) => afterMinute || d.paneKey === keys[0])).toEqual([])
      } finally {
        env.done()
      }
    }
  })

  it('lets a same-millisecond push, a clear, and a restart each win during an open read', async () => {
    const env = setupBridge()
    try {
      await flushMicro()
      const [p1, p2, p3, p4] = [1, 2, 3, 4].map((n) => makePaneKey(`mr-${n}`, leaf(n)))
      ;[p1, p2, p3, p4].forEach((key) => env.push(makeRow(key, 'working', T)))
      await vi.advanceTimersByTimeAsync(20_000)
      await flushMicro()

      const first = Promise.withResolvers<AgentStatusIpcPayload[]>()
      env.getSnapshot.mockImplementationOnce(() => first.promise)
      setTabs(['mr-1', 'mr-2', 'mr-3'])
      await flushMicro()
      env.push(makeRow(p1, 'done', T))
      env.clear({ paneKey: p2 })
      first.resolve([
        makeRow(p1, 'working', T),
        makeRow(p2, 'working', T),
        makeRow(p3, 'working', T)
      ])
      await vi.advanceTimersByTimeAsync(200)
      await flushMicro()
      const rows = useAppStore.getState().agentStatusByPaneKey
      expect([rows.get(p1)?.state, rows.get(p2)?.state, rows.get(p3)?.state]).toEqual([
        'done',
        undefined,
        'working'
      ])

      const stale = Promise.withResolvers<AgentStatusIpcPayload[]>()
      env.getSnapshot.mockImplementationOnce(() => stale.promise)
      setTabs(['mr-1', 'mr-2', 'mr-3', 'mr-4'])
      await flushMicro()
      env.owner.set(p4, makeRow(p4, 'done', T))
      env.ready('inc-restart')
      await flushMicro()
      stale.resolve([makeRow(p4, 'working', T)])
      await flushMicro()
      expect(useAppStore.getState().agentStatusByPaneKey.get(p4)?.state).toBe('done')
    } finally {
      env.done()
    }
  })

  it('recovers moved panes in both orders and heals a failed read at the next event', async () => {
    const env = setupBridge()
    try {
      await flushMicro()
      const [from1, to1] = [makePaneKey('m-from1', leaf(11)), makePaneKey('m-to1', leaf(11))]
      const [from2, to2] = [makePaneKey('m-from2', leaf(12)), makePaneKey('m-to2', leaf(12))]
      const [failPane, trigPane] = [
        makePaneKey('m-fail', leaf(13)),
        makePaneKey('m-trig', leaf(14))
      ]
      ;[makeRow(from1, 'working'), makeRow(from2, 'waiting'), makeRow(failPane, 'working')].forEach(
        env.push
      )
      await vi.advanceTimersByTimeAsync(20_000)
      await flushMicro()

      env.owner.delete(from1)
      env.owner.set(to1, makeRow(to1, 'working', T))
      env.owner.delete(from2)
      env.owner.set(to2, makeRow(to2, 'waiting', T))
      env.ownerMoves.set(from2, to2)
      transferAgentPaneAuthorityAlias({ fromPaneKey: from1, toPaneKey: to1 })
      setTabs(['m-to1', 'm-from2', 'm-to2', 'm-trig'])
      await flushMicro()
      expect(useAppStore.getState().agentStatusByPaneKey.get(to1)?.state).toBe('working')
      expect(useAppStore.getState().agentStatusByPaneKey.get(to2)?.state).toBe('waiting')

      vi.spyOn(console, 'warn').mockImplementation(() => {})
      env.getSnapshot.mockRejectedValueOnce(new Error('offline'))
      setTabs(['m-to1', 'm-from2', 'm-to2', 'm-trig', 'm-fail'])
      await flushMicro()
      expect(useAppStore.getState().agentStatusByPaneKey.get(failPane)).toBeUndefined()
      env.push(makeRow(trigPane, 'working', T + 25_000))
      await vi.advanceTimersByTimeAsync(100)
      await flushMicro()
      expect(useAppStore.getState().agentStatusByPaneKey.get(failPane)?.state).toBe('working')
    } finally {
      env.done()
    }
  })

  it('keeps a defined restart id when two asked marks resolve to the same owner', async () => {
    const env = setupBridge()
    try {
      await flushMicro()
      const from = makePaneKey('m-omp-from', leaf(21))
      const to = makePaneKey('m-omp-to', leaf(21))
      env.push({ ...makeRow(from, 'working'), agentType: 'omp', authorityRestartId: 'restart-1' })
      env.push({ ...makeRow(to, 'working'), agentType: 'omp' })
      await vi.advanceTimersByTimeAsync(20_000)
      await flushMicro()

      env.owner.delete(from)
      transferAgentPaneAuthorityAlias({ fromPaneKey: from, toPaneKey: to })
      useAppStore.setState({ recentlyRetiredAgentStatusPaneKeys: { [to]: 'restart-1' } })
      setTabs(['m-omp-to'])
      await flushMicro()
      expect(useAppStore.getState().agentStatusByPaneKey.get(to)?.state).toBe('working')
    } finally {
      env.done()
    }
  })

  it('restores taken marks without retrying immediately when applying a reply throws', async () => {
    const env = setupBridge()
    try {
      await flushMicro()
      const [p1, p2, trig] = [22, 23, 24].map((n) => makePaneKey(`m-tx-${n}`, leaf(n)))
      ;[makeRow(p1, 'working'), makeRow(p2, 'waiting')].forEach(env.push)
      await vi.advanceTimersByTimeAsync(20_000)
      await flushMicro()

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const origTransact = useAppStore.getState().transactAgentStatuses
      useAppStore.setState({
        transactAgentStatuses: () => {
          useAppStore.setState({ transactAgentStatuses: origTransact })
          throw new Error('tx-failed')
        }
      })
      setTabs(['m-tx-22', 'm-tx-23', 'm-tx-24'])
      await flushMicro()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(useAppStore.getState().agentStatusByPaneKey.get(p1)).toBeUndefined()
      expect(useAppStore.getState().agentStatusByPaneKey.get(p2)).toBeUndefined()

      const readsAfterThrow = env.getSnapshot.mock.calls.length
      await vi.advanceTimersByTimeAsync(10_000)
      await flushMicro()
      expect(env.getSnapshot).toHaveBeenCalledTimes(readsAfterThrow)

      env.push(makeRow(trig, 'working', T + 35_000))
      await vi.advanceTimersByTimeAsync(100)
      await flushMicro()
      const rows = useAppStore.getState().agentStatusByPaneKey
      expect([rows.get(p1)?.state, rows.get(p2)?.state]).toEqual(['working', 'waiting'])
    } finally {
      env.done()
    }
  })

  it('reopens missed-pane reads after a reply lands while the session is not ready', async () => {
    const env = setupBridge()
    try {
      await flushMicro()
      const p = makePaneKey('m-void', leaf(25))
      env.push(makeRow(p, 'working'))
      await vi.advanceTimersByTimeAsync(20_000)
      await flushMicro()

      const pendingRead = Promise.withResolvers<AgentStatusIpcPayload[]>()
      env.getSnapshot.mockImplementationOnce(() => pendingRead.promise)
      setTabs(['m-void'])
      await flushMicro()

      useAppStore.setState({ workspaceSessionReady: false, tabsByWorktree: {} })
      pendingRead.resolve([makeRow(p, 'working')])
      await flushMicro()
      expect(useAppStore.getState().agentStatusByPaneKey.get(p)).toBeUndefined()

      useAppStore.setState({ workspaceSessionReady: true })
      await flushMicro()
      setTabs(['m-void'])
      await flushMicro()
      expect(useAppStore.getState().agentStatusByPaneKey.get(p)?.state).toBe('working')
    } finally {
      env.done()
    }
  })
})
