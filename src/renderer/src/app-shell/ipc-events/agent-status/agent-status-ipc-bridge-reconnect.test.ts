import { applyWebSessionTabsStorePatch } from '@/runtime/web-session-tabs-sync/snapshots/store-patch'
import { createWebSessionTabsSnapshotPatch } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import {
  ENV,
  makeSnapshot
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { failedTerminalTurn } from '#shared/remote-runtime/session-graph/runtime-client-events'
import { afterEach, describe, expect, it, vi } from 'vitest'
const dispatched = vi.hoisted(
  (): { paneKey: string; snapshot?: AgentCompletionStatusSnapshot }[] => []
)
vi.mock('../../../components/terminal-pane/notifications/dispatch-terminal-notification', () => ({
  dispatchTerminalNotification: (
    _wt: string,
    event: {
      paneKey: string
      agentStatusSnapshot?: AgentCompletionStatusSnapshot
      onDispatchResult?: (result: { delivered: boolean }) => void
    }
  ) => {
    dispatched.push({ paneKey: event.paneKey, snapshot: event.agentStatusSnapshot })
    event.onDispatchResult?.({ delivered: true })
  }
}))
import { useAppStore } from '@/store'
import type { AgentCompletionStatusSnapshot } from '@/components/terminal-pane/agent-completion/agent-completion-coordinator-types'
import { isSupersededAgentCompletionSnapshot } from '@/components/terminal-pane/agent-completion/agent-completion-snapshot-staleness'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { installStatusProjection } from '@/components/native-chat/session/status/StructuredAgentSessionStatusBridge'
import { resetStructuredAgentSessionStatusFeedsForTests } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { makePaneKey, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  forgetAgentPaneAuthorityAliasesByTabIds,
  transferAgentPaneAuthorityAlias
} from '@/store/slices/agent-status/pane-authority/agent-pane-authority'
import {
  dispatchSwitchFailure,
  resetAgentHookCompletionNotificationCoordinators
} from '../../../components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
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

it('accepts the host-settled lead failure across a background command end', () => {
  const failure = failedTerminalTurn({
    paneKey: STALE,
    worktreeId: 'wt',
    receivedAt: 200,
    stateStartedAt: 100,
    turnEndedAt: 200,
    reason: 'Limit'
  })
  expect(failure.turnCompletedAt).toBe(200)
  expect(failure.stateStartedAt).toBe(200)
  expect(
    isSupersededAgentCompletionSnapshot({ state: 'working', stateStartedAt: 100 }, failure)
  ).toBe(false)
  const idle = { state: 'done' as const, stateStartedAt: 300 }
  expect(isSupersededAgentCompletionSnapshot(idle, failure)).toBe(false)
  expect(
    isSupersededAgentCompletionSnapshot(idle, { state: 'done', prompt: '', stateStartedAt: 200 })
  ).toBe(true)
})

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
    let onSet!: (data: AgentStatusIpcPayload) => void
    let onClear!: (data: AgentStatusClearIpcPayload) => void
    let onReady!: (inc: string) => void
    const getSnapshot = vi.fn(async (paneKeys?: readonly string[]) => {
      if (!Array.isArray(paneKeys)) {
        return [...owner.values()]
      }
      const wanted = new Set(paneKeys)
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
      getSnapshot,
      push,
      clear: (d: AgentStatusClearIpcPayload) => onClear(d),
      ready: (i: string) => onReady(i),
      done
    }
  }

  afterEach(() => {
    vi.useRealTimers()
    useAppStore.setState(initial)
  })

  const failedTurn = (paneKey: string, end = T + 100) => ({
    paneKey,
    worktreeId: 'wt-m',
    stateStartedAt: end,
    receivedAt: end,
    reason: 'Limit'
  })

  it('alerts on reconnect only when the paired window missed the release', () => {
    const env = setupBridge()
    try {
      for (const online of [true, false]) {
        const parentTabId = online ? 'online' : 'offline'
        const leafId = leaf(3)
        const paneKey = makePaneKey(`web-terminal-${parentTabId}`, leafId)
        const failure = failedTurn(paneKey)
        const { worktreeId, stateStartedAt: end } = failure
        const mirror = (version: number) => {
          const held = version === 2
          const row = makeRow(paneKey, 'working')
          const snapshot = makeSnapshot(
            [
              {
                id: `${parentTabId}::${leafId}`,
                parentTabId,
                leafId,
                type: 'terminal',
                title: 'Claude',
                isActive: true,
                status: 'ready',
                terminal: parentTabId,
                turnCompletedAt: version > 1 ? end : undefined,
                agentStatus: {
                  ...row,
                  stateHistory: [],
                  updatedAt: version > 1 ? end : T,
                  terminalTitle: 'Claude',
                  mainAgent: version > 1 ? failedTerminalTurn(failure).mainAgent : undefined,
                  switchAlertAt: held ? end : undefined
                }
              }
            ],
            { worktree: worktreeId, snapshotVersion: version }
          )
          applyWebSessionTabsStorePatch(
            createWebSessionTabsSnapshotPatch(snapshot, ENV),
            { frames: [] },
            snapshot,
            version < 3
          )
        }
        mirror(1)
        mirror(2)
        vi.advanceTimersByTime(7000)
        expect(dispatched).toEqual([])
        if (online) {
          dispatchSwitchFailure(failure, 'remote:host@@online')
          expect(dispatched.splice(0).map((alert) => alert.paneKey)).toEqual([paneKey])
        }
        mirror(3)
        mirror(4)
        vi.advanceTimersByTime(2000)
        expect(dispatched.map((alert) => alert.paneKey)).toEqual(online ? [] : [paneKey])
      }
    } finally {
      env.done()
    }
  })

  it('keeps a released failure quiet when a parked mirror later sees the command end', () => {
    const env = setupBridge()
    const paneKey = makePaneKey('parked', leaf(1))
    try {
      setTabs(['parked'])
      env.push(makeRow(paneKey, 'working'))
      dispatchSwitchFailure(failedTurn(paneKey), 'remote:host@@parked')
      expect(dispatched.splice(0).map((alert) => alert.paneKey)).toEqual([paneKey])
      vi.advanceTimersByTime(60_000)
      env.push({ ...makeRow(paneKey, 'done', T + 60_000), turnCompletedAt: T + 100 })
      vi.advanceTimersByTime(2000)
      expect(dispatched).toEqual([])
      env.push(makeRow(paneKey, 'working', T + 62_000))
      env.push({ ...makeRow(paneKey, 'done', T + 63_000), turnCompletedAt: T + 63_000 })
      vi.advanceTimersByTime(2000)
      expect(dispatched.map((alert) => alert.paneKey)).toEqual([paneKey])
    } finally {
      env.done()
    }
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
        await vi.advanceTimersByTimeAsync(1_500)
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
      await vi.advanceTimersByTimeAsync(1_500)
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
      await vi.advanceTimersByTimeAsync(1_500)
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

  // A window that reloads inside the hold sees the row again only as a silent replay.
  it('holds a permission alert for a second unless the pane moves on unanswered or the window goes', () => {
    const env = setupBridge()
    const page = new EventTarget()
    Object.assign(window, {
      addEventListener: page.addEventListener.bind(page),
      removeEventListener: page.removeEventListener.bind(page)
    })
    const pane = (i: number) => makePaneKey(`ask-${i}`, leaf(i))
    const panes = [0, 1, 2, 3, 4, 5].map(pane)
    const [answered, unanswered, joined, open, released, lost] = panes
    const hostOf = (paneKey: string) => (paneKey === lost ? 'ssh:host-1' : null)
    const ask = (paneKey: string, tool: string) =>
      env.push({
        ...makeRow(paneKey, 'waiting', T + 1),
        connectionId: hostOf(paneKey),
        interactivePrompt: JSON.stringify({ approval: { tool } })
      })
    // The real dispatcher drops a snapshot that the pane's stored row supersedes.
    const alerted = () =>
      dispatched
        .splice(0)
        .filter(
          ({ paneKey, snapshot }) =>
            !isSupersededAgentCompletionSnapshot(
              useAppStore.getState().agentStatusByPaneKey.get(paneKey),
              snapshot
            )
        )
        .map((alert) => alert.paneKey)
    try {
      setTabs(panes.map((_, i) => `ask-${i}`))
      for (const key of panes) {
        env.push({ ...makeRow(key, 'working'), connectionId: hostOf(key) })
      }
      for (const key of [answered, unanswered, joined, released, lost]) {
        ask(key, 'Read')
      }
      vi.advanceTimersByTime(400)
      expect(alerted()).toEqual([])
      expect(useAppStore.getState().agentStatusByPaneKey.get(answered)?.state).toBe('waiting')

      env.push({ ...makeRow(answered, 'working', T + 400), permissionSettled: true })
      ask(joined, 'Bash')
      env.push(makeRow(released, 'working', T + 400))
      env.clear({ transient: true, connectionId: 'ssh:host-1', clearedAt: T + 400 })
      vi.advanceTimersByTime(300)
      expect(alerted().sort()).toEqual([joined, released, lost])

      ask(open, 'Read')
      vi.advanceTimersByTime(200)
      expect(alerted()).toEqual([])
      vi.advanceTimersByTime(200)
      expect(alerted()).toEqual([unanswered])
      page.dispatchEvent(new Event('pagehide'))
      expect(alerted()).toEqual([open])
      vi.advanceTimersByTime(5_000)
      expect(alerted()).toEqual([])
    } finally {
      env.done()
    }
  })

  it('waits 1.5s before reading loaded missed panes, honors wait changes, and batches 1,000 panes', async () => {
    const env = setupBridge()
    try {
      await flushMicro()
      const [p1, p2, p3, p4, p5, p6] = [1, 2, 3, 4, 5, 6].map((n) =>
        makePaneKey(`mw-${n}`, leaf(n))
      )
      const p4Moved = makePaneKey('mw-4b', leaf(4))
      ;[p1, p2, p3, p4, p5, p6].forEach((key) => env.push(makeRow(key, 'working', T)))
      await vi.advanceTimersByTimeAsync(20_000)
      await flushMicro()
      env.getSnapshot.mockClear()

      setTabs(['mw-1', 'mw-2', 'mw-3', 'mw-4', 'mw-5'])
      await vi.advanceTimersByTimeAsync(1_000)
      expect(env.getSnapshot).not.toHaveBeenCalled()

      env.push(makeRow(p1, 'done', T + 21_000))
      env.clear({ paneKey: p2 })
      transferAgentPaneAuthorityAlias({ fromPaneKey: p4, toPaneKey: p4Moved })
      setTabs(['mw-1', 'mw-2', 'mw-4b', 'mw-5'])
      await vi.advanceTimersByTimeAsync(500)
      await flushMicro()

      expect(env.getSnapshot).toHaveBeenCalledTimes(1)
      expect(env.getSnapshot.mock.calls[0]?.[0]).toEqual([p4, p4Moved, p5, p5])
      const rows = useAppStore.getState().agentStatusByPaneKey
      expect([
        rows.get(p1)?.state,
        rows.get(p2)?.state,
        rows.get(p3)?.state,
        rows.get(p4Moved)?.state,
        rows.get(p5)?.state
      ]).toEqual(['done', undefined, undefined, 'working', 'working'])

      env.getSnapshot.mockClear()
      setTabs(['mw-1', 'mw-2', 'mw-4b', 'mw-5', 'mw-6'])
      await vi.advanceTimersByTimeAsync(500)
      env.owner.set(p6, makeRow(p6, 'done', T + 22_000))
      env.ready('inc-wait')
      await vi.advanceTimersByTimeAsync(1_500)
      await flushMicro()
      expect(env.getSnapshot).toHaveBeenCalledTimes(1)
      expect(env.getSnapshot.mock.calls[0]?.[0]).toBeUndefined()
      expect(useAppStore.getState().agentStatusByPaneKey.get(p6)?.state).toBe('done')

      env.getSnapshot.mockClear()
      const pLate = makePaneKey('mw-late', leaf(7))
      const pDisp = makePaneKey('mw-disp', leaf(8))
      ;[pLate, pDisp].forEach((key) => env.push(makeRow(key, 'working', T + 23_000)))
      await vi.advanceTimersByTimeAsync(20_000)
      await flushMicro()
      setTabs(['mw-late'])
      vi.setSystemTime(Date.now() + 60_000)
      await vi.advanceTimersByTimeAsync(1_500)
      await flushMicro()
      expect(useAppStore.getState().agentStatusByPaneKey.get(pLate)?.state).toBe('working')

      env.getSnapshot.mockClear()
      const bulk = Array.from({ length: 1_000 }, (_, i) => makePaneKey(`mb-${i}`, leaf(100 + i)))
      bulk.forEach((key) => env.push(makeRow(key, 'working', Date.now())))
      await vi.advanceTimersByTimeAsync(20_000)
      await flushMicro()
      expect(env.getSnapshot).not.toHaveBeenCalled()
      setTabs(bulk.map((_, i) => `mb-${i}`))
      await vi.advanceTimersByTimeAsync(1_400)
      expect(env.getSnapshot).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(100)
      await flushMicro()
      expect(env.getSnapshot).toHaveBeenCalledTimes(1)
      expect(env.getSnapshot.mock.calls[0]?.[0]).toHaveLength(2_000)

      env.getSnapshot.mockClear()
      setTabs(['mw-disp'])
      env.done()
      await vi.advanceTimersByTimeAsync(5_000)
      await flushMicro()
      expect(env.getSnapshot).not.toHaveBeenCalled()
    } finally {
      forgetAgentPaneAuthorityAliasesByTabIds(['mw-4', 'mw-4b'])
      env.done()
    }
  })

  it('restores forgotten finished terminal and chat on open with no alert or unread mark', async () => {
    const env = setupBridge()
    let emitFeed!: (result: unknown) => void
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test adds the local runtime feed subscription used by installStatusProjection.
    ;(window.api as Record<string, unknown>).runtime = {
      subscribe: (
        _req: unknown,
        onResponse: (res: { ok: true; result: unknown; _meta: { runtimeId: string } }) => void
      ) => {
        emitFeed = (result) => onResponse({ ok: true, result, _meta: { runtimeId: 'rt-local' } })
        return { unsubscribe: () => {} }
      }
    }
    const stopChat = installStatusProjection()
    try {
      await flushMicro()
      const pTerm = makePaneKey('fo-term', leaf(1))
      const chatId = 'fo-chat-1'
      const pChat = chatPaneKey(chatId)
      const bgKeys = Array.from({ length: 505 }, (_, i) => makePaneKey(`fo-bg-${i}`, leaf(10 + i)))
      useAppStore.setState({
        activeWorktreeId: 'wt-bg',
        tabsByWorktree: {
          'wt-open': [makeTab({ id: 'fo-term', worktreeId: 'wt-open' })],
          'wt-bg': bgKeys.map((_, i) => makeTab({ id: `fo-bg-${i}`, worktreeId: 'wt-bg' }))
        },
        unifiedTabsByWorktree: {
          'wt-open': [
            makeUnifiedTab({
              id: 'fo-chat-tab',
              entityId: chatId,
              groupId: 'g-open',
              worktreeId: 'wt-open',
              executionHostId: LOCAL_EXECUTION_HOST_ID,
              contentType: 'agent-session',
              agentSessionAgent: 'claude'
            })
          ]
        }
      })
      await flushMicro()
      emitFeed({
        type: 'snapshot',
        sessions: [
          {
            sessionId: chatId,
            agent: 'claude',
            status: 'idle',
            turnOutcome: 'success',
            latestPrompt: 'chat prompt',
            updatedAt: T + 1,
            hostExecutionOwned: true
          }
        ]
      })
      const termRow: AgentStatusIpcPayload = { ...makeRow(pTerm, 'done', T), worktreeId: 'wt-open' }
      env.owner.set(pTerm, termRow)
      const store = useAppStore.getState()
      store.transactAgentStatuses((tx) => {
        tx.apply({
          paneKey: pTerm,
          payload: { state: 'done', agentType: 'claude', prompt: 'p' },
          timing: { updatedAt: T, stateStartedAt: T },
          routing: { tabId: 'fo-term', worktreeId: 'wt-open' }
        })
        bgKeys.forEach((key, i) => {
          tx.apply({
            paneKey: key,
            payload: { state: 'done', agentType: 'claude', prompt: 'bg' },
            timing: { updatedAt: T + 100 + i, stateStartedAt: T + 100 + i },
            routing: { tabId: `fo-bg-${i}`, worktreeId: 'wt-bg' }
          })
        })
      })
      expect(useAppStore.getState().agentStatusByPaneKey.has(pTerm)).toBe(false)
      expect(useAppStore.getState().agentStatusByPaneKey.has(pChat)).toBe(false)
      env.getSnapshot.mockClear()
      dispatched.length = 0

      useAppStore.setState({ activeWorktreeId: 'wt-open' })
      expect(useAppStore.getState().agentStatusByPaneKey.get(pChat)?.state).toBe('done')
      expect(env.getSnapshot).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1_500)
      await flushMicro()
      expect(env.getSnapshot).toHaveBeenCalledTimes(1)
      expect(env.getSnapshot.mock.calls[0]?.[0]).toEqual([pTerm, pTerm])
      expect(useAppStore.getState().agentStatusByPaneKey.get(pTerm)?.state).toBe('done')
      expect(dispatched).toEqual([])
      expect(useAppStore.getState().unreadTerminalTabs).toEqual({})
      expect(useAppStore.getState().unreadAgentCompletionPanes).toEqual({})

      useAppStore.setState({ activeWorktreeId: 'wt-other' })
      useAppStore.setState({ activeWorktreeId: 'wt-open' })
      await vi.advanceTimersByTimeAsync(1_500)
      await flushMicro()
      expect(env.getSnapshot).toHaveBeenCalledTimes(1)
    } finally {
      stopChat()
      resetStructuredAgentSessionStatusFeedsForTests()
      env.done()
    }
  })

  it('follows moved terminal panes when opening workspaces', async () => {
    const env = setupBridge()
    try {
      await flushMicro()
      const pMoved = makePaneKey('cm-move-src', leaf(4))
      const pMovedTo = makePaneKey('cm-move-dst', leaf(4))
      const bgKeys = Array.from({ length: 505 }, (_, i) => makePaneKey(`cm-bg-${i}`, leaf(20 + i)))
      useAppStore.setState({
        activeWorktreeId: 'wt-bg',
        tabsByWorktree: {
          'wt-src': [makeTab({ id: 'cm-move-src', worktreeId: 'wt-src' })],
          'wt-bg': bgKeys.map((_, i) => makeTab({ id: `cm-bg-${i}`, worktreeId: 'wt-bg' }))
        }
      })
      env.owner.set(pMoved, { ...makeRow(pMoved, 'done', T), worktreeId: 'wt-src' })
      useAppStore.getState().transactAgentStatuses((tx) => {
        tx.apply({
          paneKey: pMoved,
          payload: { state: 'done', agentType: 'claude', prompt: 'p' },
          timing: { updatedAt: T, stateStartedAt: T },
          routing: { tabId: 'cm-move-src', worktreeId: 'wt-src' }
        })
        bgKeys.forEach((key, i) => {
          tx.apply({
            paneKey: key,
            payload: { state: 'done', agentType: 'claude', prompt: 'bg' },
            timing: { updatedAt: T + 100 + i, stateStartedAt: T + 100 + i },
            routing: { tabId: `cm-bg-${i}`, worktreeId: 'wt-bg' }
          })
        })
      })
      env.getSnapshot.mockClear()

      transferAgentPaneAuthorityAlias({ fromPaneKey: pMoved, toPaneKey: pMovedTo })
      useAppStore.setState({
        tabsByWorktree: {
          'wt-dst': [makeTab({ id: 'cm-move-dst', worktreeId: 'wt-dst' })],
          'wt-bg': bgKeys.map((_, i) => makeTab({ id: `cm-bg-${i}`, worktreeId: 'wt-bg' }))
        }
      })

      useAppStore.setState({ activeWorktreeId: 'wt-dst' })
      await vi.advanceTimersByTimeAsync(1_500)
      await flushMicro()
      expect(env.getSnapshot).toHaveBeenCalledTimes(1)
      expect(env.getSnapshot.mock.calls[0]?.[0]).toEqual([pMoved, pMovedTo])
      expect(useAppStore.getState().agentStatusByPaneKey.get(pMovedTo)?.state).toBe('done')
    } finally {
      forgetAgentPaneAuthorityAliasesByTabIds(['cm-move-src', 'cm-move-dst'])
      env.done()
    }
  })

  it('keeps a dismissed chat dismissed after its workspace opens', async () => {
    const env = setupBridge()
    let emitFeed!: (result: unknown) => void
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test adds the local runtime feed subscription used by installStatusProjection.
    ;(window.api as Record<string, unknown>).runtime = {
      subscribe: (
        _req: unknown,
        onResponse: (res: { ok: true; result: unknown; _meta: { runtimeId: string } }) => void
      ) => {
        emitFeed = (result) => onResponse({ ok: true, result, _meta: { runtimeId: 'rt-local' } })
        return { unsubscribe: () => {} }
      }
    }
    const stopChat = installStatusProjection()
    try {
      await flushMicro()
      const chatId = 'dismissed-chat-1'
      const evictedChatId = 'dismissed-chat-2'
      const pChat = chatPaneKey(chatId)
      const pEvictedChat = chatPaneKey(evictedChatId)
      const bgKeys = Array.from({ length: 505 }, (_, i) => makePaneKey(`dc-bg-${i}`, leaf(10 + i)))
      useAppStore.setState({
        activeWorktreeId: 'wt-bg',
        tabsByWorktree: {
          'wt-bg': bgKeys.map((_, i) => makeTab({ id: `dc-bg-${i}`, worktreeId: 'wt-bg' }))
        },
        unifiedTabsByWorktree: {
          'wt-open': [
            makeUnifiedTab({
              id: 'dismissed-chat-tab',
              entityId: chatId,
              groupId: 'g-open',
              worktreeId: 'wt-open',
              executionHostId: LOCAL_EXECUTION_HOST_ID,
              contentType: 'agent-session',
              agentSessionAgent: 'claude'
            }),
            makeUnifiedTab({
              id: 'dismissed-evicted-chat-tab',
              entityId: evictedChatId,
              groupId: 'g-open',
              worktreeId: 'wt-open',
              executionHostId: LOCAL_EXECUTION_HOST_ID,
              contentType: 'agent-session',
              agentSessionAgent: 'claude'
            })
          ]
        }
      })
      await flushMicro()
      emitFeed({
        type: 'snapshot',
        sessions: [
          {
            sessionId: chatId,
            agent: 'claude',
            status: 'idle',
            turnOutcome: 'success',
            latestPrompt: 'done prompt',
            updatedAt: T,
            hostExecutionOwned: true
          },
          {
            sessionId: evictedChatId,
            agent: 'claude',
            status: 'idle',
            turnOutcome: 'failure',
            latestPrompt: 'failed prompt',
            updatedAt: T + 1,
            hostExecutionOwned: true
          }
        ]
      })
      expect(useAppStore.getState().agentStatusByPaneKey.has(pChat)).toBe(true)
      expect(useAppStore.getState().agentStatusByPaneKey.has(pEvictedChat)).toBe(true)

      useAppStore.getState().dropAgentStatus(pChat)
      expect(useAppStore.getState().agentStatusByPaneKey.has(pChat)).toBe(false)

      useAppStore.getState().transactAgentStatuses((tx) => {
        bgKeys.forEach((key, i) => {
          tx.apply({
            paneKey: key,
            payload: { state: 'done', agentType: 'claude', prompt: 'bg' },
            timing: { updatedAt: T + 100 + i, stateStartedAt: T + 100 + i },
            routing: { tabId: `dc-bg-${i}`, worktreeId: 'wt-bg' }
          })
        })
      })
      expect(useAppStore.getState().agentStatusByPaneKey.has(pEvictedChat)).toBe(false)

      useAppStore.getState().dropAgentStatus(pEvictedChat)

      useAppStore.setState({ activeWorktreeId: 'wt-open' })
      await flushMicro()
      expect(useAppStore.getState().agentStatusByPaneKey.has(pChat)).toBe(false)
      expect(useAppStore.getState().agentStatusByPaneKey.has(pEvictedChat)).toBe(false)
    } finally {
      stopChat()
      resetStructuredAgentSessionStatusFeedsForTests()
      env.done()
    }
  })
})
