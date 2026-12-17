// A hidden window hears a remote agent's finish and its need for input while minimized: the host's
// terminalAgentAttention client event wakes that host's parked session mirror, and the woken
// inventory carries the edge to the notifier (#70636).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trackSessionMirrorVisibility } from './session-mirror-attention-wake'
import {
  advanceRuntimeEnvironmentConnectionGeneration,
  getRuntimeEnvironmentConnectionGeneration
} from '@/store/slices/runtime-status/runtime-status-connection-generation'
import {
  getRuntimeEnvironmentRevision,
  replaceRuntimeEnvironmentRevisions
} from '../../rpc/environment-revisions/runtime-environment-revision'
import type { TerminalAgentAttentionEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionTerminalClientTab } from '../../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  LEAF_ID,
  NOW,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'

const visibility = vi.hoisted(() => ({ visible: true, listeners: new Set<() => void>() }))
vi.mock('@/lib/window-activity/window-park-visibility', () => ({
  WINDOW_HIDE_PARK_GRACE_MS: 500,
  getWindowParkVisible: () => visibility.visible,
  subscribeWindowParkVisibility: (onChange: () => void) => {
    visibility.listeners.add(onChange)
    return () => visibility.listeners.delete(onChange)
  }
}))
type Stream = {
  args: { selector: string; method: string; background?: boolean }
  onResponse: (response: RuntimeRpcResponse<unknown>) => void
  closed: boolean
}
const streams = vi.hoisted((): Stream[] => [])
vi.mock('../../rpc/environment-revisions/runtime-environment-pairing-refresh', async (actual) => ({
  ...(await actual<object>()),
  subscribeRuntimeEnvironment: async (
    args: Stream['args'],
    callbacks: { onResponse: Stream['onResponse'] }
  ) => {
    const stream: Stream = { args, onResponse: callbacks.onResponse, closed: false }
    streams.push(stream)
    return {
      unsubscribe: () => {
        stream.closed = true
      }
    }
  }
}))
let bootstrap: PromiseWithResolvers<RuntimeRpcResponse<unknown>>
const observe = vi.hoisted(() => vi.fn())
vi.mock(
  '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications',
  async (actual) => ({
    ...(await actual<object>()),
    observeAgentHookCompletionForNotification: observe
  })
)

const { installGlobalSessionTabsSubscriptions } = await import('./global-session-subscription')
const { useAppStore } = await import('@/store')
const { subscribeRuntimeClientEvents } =
  await import('../../rpc/subscriptions/runtime-client-events')
const { emitRuntimeClientWindowEvent } =
  await import('@/hooks/ipc-events/runtime-events/runtime-client-window-events')

const ENV_ID = 'env-wsl'
const HOST_TAB_ID = 'host-tab-1'
const PANE_KEY = `${toWebTerminalSurfaceTabId(HOST_TAB_ID)}:${LEAF_ID}`
const RUNTIME_ID = 'wsl-runtime'

function surface(
  agentStatus: Partial<AgentStatusEntry>,
  tabId = HOST_TAB_ID
): RuntimeMobileSessionTerminalClientTab {
  return {
    type: 'terminal',
    id: `${tabId}::${LEAF_ID}`,
    title: 'Claude Code',
    parentTabId: tabId,
    leafId: LEAF_ID,
    isActive: true,
    status: 'ready',
    terminal: 'term_agent',
    agentStatus: {
      state: 'working',
      prompt: 'build it',
      agentType: 'claude',
      paneKey: `${tabId}:${LEAF_ID}`,
      worktreeId: WT,
      terminalHandle: 'term_agent',
      updatedAt: NOW,
      stateStartedAt: NOW,
      stateHistory: [],
      ...agentStatus
    }
  }
}

function inventory(
  stream: Stream,
  snapshotVersion: number,
  ...tabs: RuntimeMobileSessionTerminalClientTab[]
) {
  stream.onResponse({
    id: 'session.tabs.subscribeAll',
    ok: true,
    result: {
      type: 'snapshots',
      authoritative: true,
      snapshots: [makeSnapshot(tabs, { snapshotVersion })]
    },
    _meta: { runtimeId: RUNTIME_ID }
  })
}

function setVisible(visible: boolean): void {
  visibility.visible = visible
  for (const listener of visibility.listeners) {
    listener()
  }
}

const mirrorStreams = (): Stream[] =>
  streams.filter((stream) => stream.args.method === 'session.tabs.subscribeAll')

function installMirror(ids = [ENV_ID]): () => void {
  const ref = <T>(current: T) => ({ current })
  return installGlobalSessionTabsSubscriptions({
    runtimeSessionMirrorEnvironmentKey: ids
      .map((id) =>
        [
          id,
          '',
          getRuntimeEnvironmentConnectionGeneration(id),
          getRuntimeEnvironmentRevision(id)
        ].join('\u0001')
      )
      .join('\0'),
    workspaceSessionReady: true,
    refs: {
      activeRuntimeEnvironmentId: ref<string | null>(null),
      activeRuntimeWorktreeKey: ref<string | null>(null),
      visibilityResumeOmissions: ref(new Map()),
      snapshotReceipt: ref(() => {}),
      snapshotApply: ref(() => true),
      snapshotAccepted: ref(() => {}),
      ownerRevisions: ref(new Map())
    }
  })!
}

async function minimizedAfter(
  row: Partial<AgentStatusEntry> = { state: 'working' }
): Promise<() => void> {
  const dispose = installMirror()
  await vi.advanceTimersByTimeAsync(0)
  inventory(mirrorStreams()[0]!, 1, surface(row))
  await vi.advanceTimersByTimeAsync(0)
  setVisible(false)
  await vi.advanceTimersByTimeAsync(500)
  expect(mirrorStreams()[0]!.closed).toBe(true)
  observe.mockClear()
  return dispose
}

async function hostRaisesAttention(edge?: TerminalAgentAttentionEvent['edge']): Promise<void> {
  await subscribeRuntimeClientEvents(ENV_ID, (event) => emitRuntimeClientWindowEvent(ENV_ID, event))
  const clientEvents = streams.find(
    (stream) => stream.args.method === 'runtime.clientEvents.subscribe'
  )!
  clientEvents.onResponse({
    id: 'runtime.clientEvents.subscribe',
    ok: true,
    result: { type: 'terminalAgentAttention', worktreeId: WT, edge },
    _meta: { runtimeId: RUNTIME_ID }
  })
  await vi.advanceTimersByTimeAsync(0)
}

describe('agent attention through a session mirror', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
    bootstrap = Promise.withResolvers()
    const call = ({ method }: { method: string }) =>
      method === 'session.tabs.listAll'
        ? bootstrap.promise
        : Promise.resolve({ ok: false, error: { message: method } })
    vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
    useAppStore.setState(useAppStore.getInitialState(), true)
    resetWebSessionTabsSyncTestState()
    advanceRuntimeEnvironmentConnectionGeneration(ENV_ID)
    visibility.visible = true
    visibility.listeners.clear()
    streams.length = 0
    observe.mockClear()
    return trackSessionMirrorVisibility()
  })
  afterEach(() => {
    replaceRuntimeEnvironmentRevisions([])
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each(['before', 'after'])(
    'keeps attention when working bootstrap commits %s the notice',
    async (order) => {
      const dispose = installMirror()
      if (order === 'after') {
        await hostRaisesAttention()
      }
      bootstrap.resolve({
        id: 'session.tabs.listAll',
        ok: true,
        result: { authoritative: true, snapshots: [makeSnapshot([surface({ state: 'working' })])] },
        _meta: { runtimeId: RUNTIME_ID }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('working')
      observe.mockClear()
      if (order === 'before') {
        await hostRaisesAttention()
      }
      inventory(mirrorStreams()[0]!, 2, surface({ state: 'waiting' }))
      await vi.advanceTimersByTimeAsync(0)
      expect(observe.mock.calls.map(([event]) => event.payload.state)).toEqual(['waiting'])
      dispose()
    }
  )

  it.each(['host added', 'resumed'])(
    'a new stream must deliver its own inventory after %s',
    async (reason) => {
      let dispose = installMirror()
      inventory(mirrorStreams()[0]!, 1, surface({ state: 'working' }))
      await vi.advanceTimersByTimeAsync(0)
      observe.mockClear()
      if (reason === 'host added') {
        dispose()
        dispose = installMirror([ENV_ID, 'env-b'])
      } else {
        setVisible(false)
        await vi.advanceTimersByTimeAsync(600)
        setVisible(true)
      }
      await hostRaisesAttention()
      inventory(mirrorStreams()[1]!, 2, surface({ state: 'waiting' }))
      await vi.advanceTimersByTimeAsync(0)
      expect(observe.mock.calls.map(([event]) => event.paneKey)).toEqual([PANE_KEY])
      dispose()
    }
  )

  it('carries an outstanding foreground notice across a hide only until its original deadline', async () => {
    await hostRaisesAttention()
    const dispose = installMirror()
    await vi.advanceTimersByTimeAsync(50)
    setVisible(false)
    await vi.advanceTimersByTimeAsync(9_949)
    const stream = mirrorStreams()[0]!
    expect(stream.closed).toBe(false)
    inventory(stream, 1, surface({ state: 'waiting' }))
    await vi.advanceTimersByTimeAsync(1)
    expect(observe.mock.calls.map(([event]) => event.paneKey)).toEqual([PANE_KEY])
    expect(stream.closed).toBe(true)
    dispose()
  })

  it.each([-15_000, 15_000])(
    'matches only the named host transition with %i ms skew',
    async (skew) => {
      const at = NOW + skew
      setVisible(false)
      await hostRaisesAttention({ paneKey: `${HOST_TAB_ID}:${LEAF_ID}`, phase: 'needs-you', at })
      const dispose = installMirror()
      const stream = mirrorStreams()[0]!
      const row = (stamp: number, tab?: string) =>
        surface({ state: 'waiting', stateStartedAt: stamp, updatedAt: stamp }, tab)
      inventory(stream, 1, row(at - 8_300), row(at, 'other'))
      await vi.advanceTimersByTimeAsync(0)
      expect(observe.mock.calls).toHaveLength(0)
      inventory(stream, 2, row(at), row(at + 25, 'other'))
      await vi.advanceTimersByTimeAsync(0)
      expect(observe.mock.calls.map(([event]) => event.paneKey)).toEqual([PANE_KEY])
      dispose()
    }
  )

  it('preserves the original wake deadline across a host set change and an older working frame', async () => {
    setVisible(false)
    await vi.advanceTimersByTimeAsync(200)
    await hostRaisesAttention()
    const first = installMirror()
    inventory(mirrorStreams()[0]!, 1, surface({ state: 'working' }))
    await vi.advanceTimersByTimeAsync(4_000)
    observe.mockClear()
    first()
    const dispose = installMirror([ENV_ID, 'env-b'])
    await vi.advanceTimersByTimeAsync(0)
    const [old, current] = mirrorStreams()
    expect(old!.closed).toBe(true)
    expect(current!.args).toMatchObject({ selector: ENV_ID, background: true })
    const row = surface({ state: 'waiting', updatedAt: NOW + 100, stateStartedAt: NOW + 100 })
    inventory(old!, 2, row)
    inventory(current!, 2, row)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(observe.mock.calls.map(([event]) => event.paneKey)).toEqual([PANE_KEY])
    expect(current!.closed).toBe(true)
    dispose()
  })

  it('a workspace-only notice cannot choose between tied panes or announce a restamp', async () => {
    await hostRaisesAttention()
    const dispose = installMirror()
    const stream = mirrorStreams()[0]!
    inventory(stream, 1, surface({ state: 'waiting', stateStartedAt: NOW - 60_000 }))
    await vi.advanceTimersByTimeAsync(0)
    inventory(stream, 2, surface({ state: 'waiting' }), surface({ state: 'blocked' }, 'second'))
    await vi.advanceTimersByTimeAsync(0)
    expect(observe.mock.calls).toHaveLength(0)
    dispose()
  })

  it('admits only fresh attention from the signaled workspace on first foreground inventory', async () => {
    await hostRaisesAttention()
    const dispose = installMirror()
    const other = 'repo::/other'
    const waiting = surface({ state: 'waiting' })
    const unrelated = surface({ state: 'blocked', worktreeId: other }, 'other')
    const old = surface({ state: 'waiting', stateStartedAt: NOW - 8_300 }, 'old')
    mirrorStreams()[0]!.onResponse({
      id: 'session.tabs.subscribeAll',
      ok: true,
      result: {
        type: 'snapshots',
        snapshots: [makeSnapshot([unrelated], { worktree: other }), makeSnapshot([old, waiting])]
      },
      _meta: { runtimeId: RUNTIME_ID }
    })
    await vi.advanceTimersByTimeAsync(0)
    const rows = useAppStore.getState().agentStatusByPaneKey
    expect(rows.get(`${toWebTerminalSurfaceTabId('other')}:${LEAF_ID}`)?.state).toBe('blocked')
    expect(rows.get(`${toWebTerminalSurfaceTabId('old')}:${LEAF_ID}`)?.state).toBe('waiting')
    expect(observe.mock.calls.map(([event]) => event.paneKey)).toEqual([PANE_KEY])
    expect(observe.mock.calls[0]![0].hostAttestedEdge).toBe(true)
    dispose()
  })

  it.each(['expiry', 'reconnect', 're-pair'])(
    'drops first-inventory evidence after %s',
    async (change) => {
      await hostRaisesAttention()
      if (change === 'reconnect') {
        advanceRuntimeEnvironmentConnectionGeneration(ENV_ID)
      } else if (change === 're-pair') {
        replaceRuntimeEnvironmentRevisions([{ id: ENV_ID, createdAt: NOW }])
      } else {
        await vi.advanceTimersByTimeAsync(10_001)
      }
      const dispose = installMirror()
      inventory(mirrorStreams()[0]!, 1, surface({ state: 'waiting' }))
      await vi.advanceTimersByTimeAsync(0)
      expect(useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('waiting')
      expect(observe.mock.calls).toHaveLength(0)
      dispose()
    }
  )

  it.each([
    ['done', { state: 'done', lastAssistantMessage: 'Built it.' }],
    ['waiting', { state: 'waiting', toolName: 'AskUserQuestion' }],
    ['blocked', { state: 'blocked', toolName: 'Bash' }]
  ] as const)('delivers a %s edge from the woken inventory', async (state, row) => {
    const dispose = await minimizedAfter()
    await hostRaisesAttention()

    const woken = mirrorStreams()[1]
    expect(woken).toBeDefined()
    expect(woken!.args).toMatchObject({ selector: ENV_ID, background: true })
    inventory(woken!, 2, surface({ ...row, updatedAt: NOW + 1_000, stateStartedAt: NOW + 1_000 }))
    await vi.advanceTimersByTimeAsync(0)

    expect(observe).toHaveBeenCalledTimes(1)
    expect(observe.mock.calls[0]![0]).toMatchObject({ paneKey: PANE_KEY, payload: { state } })
    expect(observe.mock.calls[0]![0]).not.toHaveProperty('seedOnly')

    // The hold ends and the mirror parks; the reveal's inventory restates the same row, which is
    // no second alert.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(woken!.closed).toBe(true)
    setVisible(true)
    await vi.advanceTimersByTimeAsync(0)
    const revealed = mirrorStreams()[2]!
    expect(revealed.args.background).toBeUndefined()
    inventory(revealed, 2, surface({ ...row, updatedAt: NOW + 1_000, stateStartedAt: NOW + 1_000 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(observe).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('announces no old rows when a mirror installed while hidden first hydrates on a wake', async () => {
    setVisible(false)
    const dispose = installMirror()
    await vi.advanceTimersByTimeAsync(0)
    expect(mirrorStreams()).toHaveLength(0)
    await hostRaisesAttention()
    const woken = mirrorStreams()[0]!
    expect(woken.args.background).toBe(true)
    const longAgo = NOW - 20 * 60 * 60 * 1000
    inventory(woken, 1, surface({ state: 'done', updatedAt: longAgo, stateStartedAt: longAgo }))
    await vi.advanceTimersByTimeAsync(0)
    expect(observe).not.toHaveBeenCalled()
    dispose()
  })

  it.each([
    ['done', { state: 'done', lastAssistantMessage: 'Built it.' }],
    ['waiting', { state: 'waiting', toolName: 'AskUserQuestion' }]
  ] as const)(
    'announces no %s row the window saw before hiding, re-stamped while parked',
    async (_state, row) => {
      const seen = { ...row, updatedAt: NOW, stateStartedAt: NOW - 60_000 }
      const dispose = await minimizedAfter(seen)
      await hostRaisesAttention()
      const woken = mirrorStreams()[1]!
      inventory(woken, 2, { ...surface({ ...seen, updatedAt: NOW + 5_000 }), title: 'Renamed' })
      await vi.advanceTimersByTimeAsync(0)
      expect(observe).not.toHaveBeenCalled()
      dispose()
    }
  )
})
