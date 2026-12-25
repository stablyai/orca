import { afterEach, describe, expect, it, vi } from 'vitest'
const dispatched: { paneKey?: string; state?: string }[] = vi.hoisted(() => [])
vi.mock(
  '../../../components/terminal-pane/notifications/dispatch-terminal-notification',
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    dispatchTerminalNotification: (
      _wt: string,
      e: {
        paneKey?: string
        agentStatusSnapshot?: { state?: string }
        onDispatchResult?: (r: { delivered: boolean }) => void
      }
    ) => {
      dispatched.push({ paneKey: e.paneKey, state: e.agentStatusSnapshot?.state })
      e.onDispatchResult?.({ delivered: true })
    }
  })
)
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
import { registerAgentStatusIpcBridge, type AgentStatusIpcBridge } from './agent-status-ipc-bridge'
import { mergeUnloadedRecord } from './agent-status-unloaded-panes'

const STALE = makePaneKey('tab-r', '11111111-1111-4111-8111-111111111111')
const STALE_2 = makePaneKey('tab-r', '55555555-5555-4555-8555-555555555555')
const KEPT = makePaneKey('tab-r', '22222222-2222-4222-8222-222222222222')
const INFLIGHT = makePaneKey('tab-r', '33333333-3333-4333-8333-333333333333')
const REMOTE = makePaneKey('tab-ssh', '44444444-4444-4444-8444-444444444444')
const WSL = makePaneKey('tab-wsl', '66666666-6666-4666-8666-666666666666')
const MOVED_FROM = makePaneKey('tab-r', '77777777-7777-4777-8777-777777777777')
const MOVED_TO = makePaneKey('tab-r', '88888888-8888-4888-8888-888888888888')
const STRUCTURED = 'chat:session-1'
const T = 1_700_000_000_000
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const pk = (t: string, n: number) => makePaneKey(t, uid(n))
const flush = async (n = 8) => {
  for (let i = 0; i < n; i += 1) {
    await Promise.resolve()
  }
}
const tick = async (ms: number) => (await vi.advanceTimersByTimeAsync(ms), flush())
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test sets only notification settings.
const NOTIFY = {
  notifications: { enabled: true, agentTaskComplete: true }
} as ReturnType<typeof useAppStore.getInitialState>['settings']
const row = (
  paneKey: string,
  state: AgentStatusIpcPayload['state'],
  at: number,
  extra?: Partial<AgentStatusIpcPayload>
): AgentStatusIpcPayload => ({
  paneKey,
  tabId: parsePaneKey(paneKey)?.tabId,
  worktreeId: 'wt',
  connectionId: null,
  state,
  agentType: 'claude',
  prompt: 'p',
  receivedAt: at,
  stateStartedAt: at,
  ...extra
})
const tab = (id: string, worktreeId = 'wt') => makeTab({ id, worktreeId })
const leaf = (n: number) => ({ type: 'leaf' as const, leafId: uid(n) })
const layout = (l: number[]) => ({
  root:
    l.length === 1
      ? leaf(l[0]!)
      : {
          type: 'split' as const,
          direction: 'horizontal' as const,
          first: leaf(l[0]!),
          second: leaf(l[1]!)
        },
  activeLeafId: uid(l[0]!),
  expandedLeafId: null
})
const loadTabs = (tabs: Record<string, number[]>) =>
  useAppStore.setState({
    tabsByWorktree: { wt: Object.keys(tabs).map((id) => tab(id)) },
    terminalLayoutsByTabId: Object.fromEntries(
      Object.entries(tabs).map(([id, l]) => [id, layout(l)])
    )
  })
const close = (b: AgentStatusIpcBridge) => (b.disposeAsyncState(), b.unsubscribeStore())
const setTabs = (wt: string, ids: string[]) =>
  useAppStore.setState((s) => ({
    tabsByWorktree: { ...s.tabsByWorktree, [wt]: ids.map((id) => tab(id, wt)) }
  }))
const get = () => useAppStore.getState()
const st = (k: string) => get().agentStatusByPaneKey.get(k)?.state

describe('agent-status-ipc-bridge backend reconnect recovery', () => {
  const initial = useAppStore.getInitialState()
  const unsubs: (() => void)[] = []
  const bridges: AgentStatusIpcBridge[] = []
  afterEach(() => {
    bridges.splice(0).forEach(close)
    vi.useRealTimers()
    vi.restoreAllMocks()
    dispatched.length = 0
    unsubs.splice(0).forEach((u) => u())
    forgetAgentPaneAuthorityAliasesByTabIds(['tab-r', 'a', 'b', 'm1f', 'm1t', 'm2f', 'm2t'])
    useAppStore.setState(initial)
    resetAgentHookCompletionNotificationCoordinators()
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
    ownerAliases = new Map<string, string>(),
    opts?: {
      startup?: Promise<AgentStatusIpcPayload[]>
      migration?: () => Promise<unknown[]>
    }
  ) {
    let onSetCb: ((data: AgentStatusIpcPayload) => void) | null = null
    let onClearCb: ((data: AgentStatusClearIpcPayload) => void) | null = null
    let first = Boolean(opts?.startup)
    const snapshotImpl = (o?: { tabIds?: readonly string[] }): AgentStatusIpcPayload[] => {
      if (!o?.tabIds) {
        return [...ownerRows.values()]
      }
      const asked = new Set(o.tabIds)
      const hasTab = (k: string) => asked.has(parsePaneKey(k)?.tabId ?? '')
      return [
        ...new Set([
          ...[...ownerRows.keys()].filter(hasTab),
          ...[...ownerAliases].filter(([l, s]) => hasTab(l) && ownerRows.has(s)).map(([, s]) => s)
        ])
      ].map((k) => ownerRows.get(k)!)
    }
    const getSnapshot = vi.fn(async (o?: { tabIds?: readonly string[] }) =>
      first ? ((first = false), opts!.startup!) : snapshotImpl(o)
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test installs only the window.api members the bridge reads.
    ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
      api: {
        agentStatus: {
          onSet: (cb: (data: AgentStatusIpcPayload) => void) => ((onSetCb = cb), () => {}),
          onClear: (cb: (data: AgentStatusClearIpcPayload) => void) => ((onClearCb = cb), () => {}),
          getSnapshot,
          getMigrationUnsupportedSnapshot: opts?.migration ?? (async () => []),
          onBackendReady: () => () => {}
        }
      }
    }
    const bridge = registerAgentStatusIpcBridge(unsubs)
    bridges.push(bridge)
    return {
      bridge,
      getSnapshot,
      snapshotImpl,
      emitSet: (r: AgentStatusIpcPayload) => {
        const { isReplay: _r, observeOnly: _o, authorityRestartId: _a, ...stored } = r
        ownerRows.set(r.paneKey, stored)
        onSetCb!(r)
      },
      emitClear: (clear: AgentStatusClearIpcPayload) => onClearCb!(clear)
    }
  }

  it('reconciles 101 and 733 unloaded panes across bulk, one-by-one, late, and layoutless loads', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(T)
    const states = ['working', 'waiting', 'done'] as const
    for (const [count, mode] of [
      [101, 'one-by-one-and-late'],
      [733, 'bulk-with-layout']
    ] as const) {
      useAppStore.setState({ ...initial, workspaceSessionReady: true })
      const { bridge, getSnapshot, emitSet } = installOwnerBridge(new Map())
      await flush(4)
      const panes = Array.from({ length: count }, (_, i) => {
        const id = `t-${mode}-${i}`
        const wt = `w-${i}`
        const r = row(
          pk(id, i + 1),
          mode === 'bulk-with-layout' ? 'working' : states[i % 3]!,
          T + i,
          { worktreeId: wt, prompt: `p-${i}` }
        )
        emitSet(r)
        return { id, wt, n: i + 1, r }
      })
      vi.advanceTimersByTime(50)
      expect(get().agentStatusByPaneKey.size).toBe(0)
      if (mode === 'one-by-one-and-late') {
        for (let i = 0; i < count; i += 1) {
          vi.setSystemTime(i === count - 1 ? T + 20_000 : T)
          const p = panes[i]!
          useAppStore.setState((s) => ({
            tabsByWorktree: { ...s.tabsByWorktree, [p.wt]: [tab(p.id, p.wt)] },
            terminalLayoutsByTabId:
              i < count - 1
                ? { ...s.terminalLayoutsByTabId, [p.id]: layout([p.n]) }
                : s.terminalLayoutsByTabId
          }))
          await flush(4)
        }
      } else {
        useAppStore.setState({
          tabsByWorktree: Object.fromEntries(panes.map((p) => [p.wt, [tab(p.id, p.wt)]])),
          terminalLayoutsByTabId: Object.fromEntries(panes.map((p) => [p.id, layout([p.n])]))
        })
        await flush(4)
      }
      expect([
        get().agentStatusByPaneKey.size,
        panes.every((p) => st(p.r.paneKey) === p.r.state)
      ]).toEqual([count, true])
      expect(getSnapshot).toHaveBeenCalled()
      close(bridge)
    }
  })

  it('handles mid-read push/clear/refused-resume/moves and keeps startup restart notices', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(T)
    useAppStore.setState({ ...initial, workspaceSessionReady: true })
    const owner = new Map<string, AgentStatusIpcPayload>()
    const aliases = new Map<string, string>()
    const { getSnapshot, snapshotImpl, emitSet, emitClear } = installOwnerBridge(owner, aliases)
    await flush(4)
    const [pPush, pClear, pRefused] = [pk('t-p', 10), pk('t-c', 11), pk('t-r', 12)]
    ;[pPush, pClear, pRefused].forEach((k) => emitSet(row(k, 'working', T, { prompt: 'old' })))
    vi.advanceTimersByTime(50)
    const deferred = Promise.withResolvers<AgentStatusIpcPayload[]>()
    const stale = snapshotImpl({ tabIds: ['t-p', 't-c', 't-r'] })
    getSnapshot.mockImplementationOnce(() => deferred.promise)
    setTabs('wt', ['t-p', 't-c', 't-r'])
    await Promise.resolve()
    emitSet(row(pPush, 'done', T, { prompt: 'new' }))
    owner.delete(pClear)
    owner.delete(pRefused)
    emitClear({ paneKey: pClear, statusUnavailable: true })
    emitClear({
      paneKey: pRefused,
      refusedResume: {
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'sess-refused' },
        expectedStatus: { paneKey: pRefused, receivedAt: T, stateStartedAt: T }
      }
    })
    deferred.resolve(stale)
    await tick(50)
    expect([
      get().agentStatusByPaneKey.get(pPush)?.prompt,
      st(pPush),
      st(pClear),
      st(pRefused)
    ]).toEqual(['new', 'done', undefined, undefined])

    const [m1f, m1t, m2f, m2t] = [pk('m1f', 21), pk('m1t', 22), pk('m2f', 23), pk('m2t', 24)]
    emitSet(row(m1f, 'waiting', T))
    emitSet(row(m2f, 'blocked', T))
    transferAgentPaneAuthorityAlias({ fromPaneKey: m1f, toPaneKey: m1t })
    transferAgentPaneAuthorityAlias({ fromPaneKey: m2f, toPaneKey: m2t })
    owner.delete(m1f)
    owner.set(m1t, row(m1t, 'waiting', T))
    aliases.set(m1f, m1t)
    vi.advanceTimersByTime(50)
    setTabs('wm', ['m1t', 'm2t'])
    await flush(6)
    expect([st(m1t), st(m2t)]).toEqual(['waiting', 'blocked'])

    const paneKey = pk('a', 2)
    const [startup, mig] = [
      Promise.withResolvers<AgentStatusIpcPayload[]>(),
      Promise.withResolvers<unknown[]>()
    ]
    useAppStore.setState({ ...initial, workspaceSessionReady: true })
    setTabs('wt', ['a'])
    installOwnerBridge(new Map(), new Map(), {
      startup: startup.promise,
      migration: () => mig.promise
    }).emitSet(row(paneKey, 'working', T))
    startup.resolve([row(paneKey, 'working', T)])
    await flush()
    mig.resolve([
      { ptyId: 'p1', paneKey, reason: 'legacy-numeric-pane-key', source: 'local', updatedAt: T }
    ])
    await flush()
    expect(Object.keys(get().migrationUnsupportedByPtyId)).toEqual(['p1'])
  })

  it('alerts once for working->done/waiting in both settings orders and stays silent on replays and late loads', async () => {
    vi.useFakeTimers()
    const [pDone, pWait, pLate] = [pk('a', 31), pk('b', 32), pk('c', 33)]
    const [pRepDone, pRepWait, pTurn2] = [pk('d', 34), pk('e', 35), pk('f', 36)]
    const oldReplay = { isReplay: true, stateStartedAt: T - 3_600_000 }
    for (const settingsAfter of [false, true]) {
      vi.setSystemTime(T)
      dispatched.length = 0
      useAppStore.setState({
        ...initial,
        workspaceSessionReady: true,
        settings: settingsAfter ? null : NOTIFY
      })
      resetAgentHookCompletionNotificationCoordinators()
      if (settingsAfter) {
        useAppStore.setState({ settings: NOTIFY })
      }
      const { bridge, emitSet } = installOwnerBridge(new Map())
      await flush()
      ;[
        row(pDone, 'working', T),
        row(pDone, 'done', T + 200),
        row(pWait, 'working', T),
        row(pWait, 'waiting', T + 200, { toolName: 'Bash', toolInput: 'ls' }),
        row(pLate, 'working', T),
        row(pLate, 'done', T + 200),
        row(pRepDone, 'done', T, { agentType: 'pi', ...oldReplay }),
        row(pRepWait, 'waiting', T, oldReplay),
        row(pTurn2, 'working', T),
        row(pTurn2, 'done', T + 100),
        row(pTurn2, 'working', T + 200, { prompt: 'q' })
      ].forEach(emitSet)
      await tick(400)
      loadTabs({ a: [31], b: [32], d: [34], e: [35], f: [36] })
      await tick(5_000)
      expect(dispatched).toEqual([
        { paneKey: pWait, state: 'waiting' },
        { paneKey: pDone, state: 'done' }
      ])
      expect([pDone, pWait, pRepDone, pRepWait, pTurn2].map(st)).toEqual([
        'done',
        'waiting',
        'done',
        'waiting',
        'working'
      ])
      vi.setSystemTime(T + 20_500)
      loadTabs({ a: [31], b: [32], c: [33], d: [34], e: [35], f: [36] })
      await tick(5_000)
      expect([dispatched.length, st(pLate)]).toEqual([2, 'done'])
      close(bridge)
    }
  })

  it('reconciles moved panes on transfer, retries failures up to 3x, and keeps dismissed rows gone', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(T)
    useAppStore.setState({ ...initial, workspaceSessionReady: true, settings: NOTIFY })
    resetAgentHookCompletionNotificationCoordinators()
    const owner = new Map<string, AgentStatusIpcPayload>()
    const { bridge, getSnapshot, emitSet, emitClear } = installOwnerBridge(owner)
    await flush()
    const [X, Y, Z, W] = [pk('a', 1), pk('a', 2), pk('z', 3), pk('a', 4)]
    const [Q, R, to] = [pk('q', 5), pk('r', 6), pk('b', 1)]
    loadTabs({ a: [1, 2] })
    emitSet(row(X, 'working', T))
    await tick(100)
    loadTabs({ a: [2], b: [1] })
    emitSet(row(X, 'done', T + 200))
    await tick(50)
    get().transferAgentPaneAuthority({ fromPaneKey: X, toPaneKey: to, ptyId: 'p1' })
    await flush()
    expect(st(to)).toBe('done')
    ;[row(Y, 'done', T + 300), row(W, 'working', T + 400)].forEach(emitSet)
    await tick(50)
    const sibling = Promise.withResolvers<AgentStatusIpcPayload[]>()
    const replyRows = [...owner.values()].filter((r) => r.tabId === 'a')
    getSnapshot.mockImplementationOnce(() => sibling.promise)
    loadTabs({ a: [2, 4], b: [1] })
    await flush()
    get().dropAgentStatus(Y)
    owner.delete(Y)
    sibling.resolve(replyRows)
    await flush()
    emitClear({ paneKey: Y })
    await flush()
    expect([st(W), st(Y)]).toEqual(['working', undefined])
    dispatched.length = 0
    ;[row(Z, 'working', T + 500), row(Z, 'done', T + 600)].forEach(emitSet)
    await tick(50)
    getSnapshot.mockRejectedValueOnce(new Error('unavailable'))
    const realTx = get().transactAgentStatuses
    let throws = 0
    useAppStore.setState({
      transactAgentStatuses: (op) => {
        if (throws++ === 0) {
          throw new Error('fold')
        }
        return realTx(op)
      }
    })
    loadTabs({ a: [2, 4], b: [1], z: [3] })
    await flush()
    const beforeRetries = st(Z)
    await tick(1_000)
    const afterFirstRetry = st(Z)
    await tick(1_000)
    expect([beforeRetries, afterFirstRetry, st(Z)]).toEqual([undefined, undefined, 'done'])
    await tick(5_000)
    expect(dispatched).toEqual([{ paneKey: Z, state: 'done' }])
    emitSet(row(Q, 'waiting', T + 8_000))
    await tick(50)
    const beforeCap = getSnapshot.mock.calls.length
    ;[1, 2, 3].forEach(() => getSnapshot.mockRejectedValueOnce(new Error('down')))
    loadTabs({ a: [2, 4], b: [1], z: [3], q: [5] })
    await tick(60_000)
    const failedCalls = getSnapshot.mock.calls.length - beforeCap
    const failedState = st(Q)
    get().updateTabTitle('q', 'renamed')
    await flush()
    expect([failedState, failedCalls, st(Q)]).toEqual([undefined, 3, 'waiting'])
    emitSet(row(R, 'waiting', T + 70_000))
    await tick(50)
    const beforeDispose = getSnapshot.mock.calls.length
    getSnapshot.mockRejectedValueOnce(new Error('4'))
    loadTabs({ a: [2, 4], b: [1], z: [3], q: [5], r: [6] })
    await flush()
    bridge.disposeAsyncState()
    await tick(5_000)
    const a1 = mergeUnloadedRecord(
      { announce: false, authorityRestartId: 'r1' },
      { announce: false, authorityRestartId: 'r2' }
    )
    expect([
      getSnapshot.mock.calls.length - beforeDispose,
      a1.authorityRestartId,
      mergeUnloadedRecord(a1, { announce: false }).authorityRestartId
    ]).toEqual([1, 'r2', 'r2'])
  })
})
