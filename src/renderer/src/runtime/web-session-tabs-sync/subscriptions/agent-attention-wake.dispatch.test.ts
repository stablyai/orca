// One Stop on a remote pane is one banner while the window is minimized, through the real hook-lane
// notifier: a done the window saw live is not re-announced by the wake's inventory, and the host's
// restatement adding the reply and verdict on the woken stream refreshes that one banner (#70636).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trackSessionMirrorVisibility } from './session-mirror-attention-wake'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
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
vi.mock('../inventory/load-initial', () => ({ loadInitialWebSessionTabs: () => {} }))
type Dispatched = {
  paneKey?: string
  terminalTitle?: string
  agentStatusSnapshot?: { state: string; agentType?: string; lastAssistantMessage?: string }
  onDispatchResult?: (result: unknown) => void
}
const dispatch = vi.hoisted(() =>
  vi.fn((_worktreeId: string, event: Dispatched) => {
    // Main answers as it would after a delivery, which starts its burst cooldown.
    event.onDispatchResult?.({ delivered: true })
    return true
  })
)
vi.mock(
  '@/components/terminal-pane/notifications/dispatch-terminal-notification',
  async (actual) => ({
    ...(await actual<object>()),
    dispatchTerminalNotification: dispatch
  })
)

const { installGlobalSessionTabsSubscriptions } = await import('./global-session-subscription')
const { useAppStore } = await import('@/store')
const { acceptedAgentStatuses } =
  await import('@/store/slices/agent-status/status-ownership/accepted-agent-statuses')
const { subscribeRuntimeClientEvents } =
  await import('../../rpc/subscriptions/runtime-client-events')
const { emitRuntimeClientWindowEvent } =
  await import('@/hooks/ipc-events/runtime-events/runtime-client-window-events')

const ENV_ID = 'env-wsl'
const HOST_TAB_ID = 'host-tab-1'
const PANE_KEY = `${toWebTerminalSurfaceTabId(HOST_TAB_ID)}:${LEAF_ID}`
const RUNTIME_ID = 'wsl-runtime'

function surface(agentStatus: Partial<AgentStatusEntry>): RuntimeMobileSessionTerminalClientTab {
  return {
    type: 'terminal',
    id: `${HOST_TAB_ID}::${LEAF_ID}`,
    title: 'Claude Code',
    parentTabId: HOST_TAB_ID,
    leafId: LEAF_ID,
    isActive: true,
    status: 'ready',
    terminal: 'term_agent',
    agentStatus: {
      state: 'working',
      prompt: 'build it',
      agentType: 'claude',
      paneKey: `${HOST_TAB_ID}:${LEAF_ID}`,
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
  tab: RuntimeMobileSessionTerminalClientTab
) {
  stream.onResponse({
    id: 'session.tabs.subscribeAll',
    ok: true,
    result: {
      type: 'snapshots',
      authoritative: true,
      snapshots: [makeSnapshot([tab], { snapshotVersion })]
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

function installMirror(): () => void {
  const ref = <T>(current: T) => ({ current })
  return installGlobalSessionTabsSubscriptions({
    runtimeSessionMirrorEnvironmentKey: `${ENV_ID}\u0001\u0001${getRuntimeEnvironmentConnectionGeneration(ENV_ID)}\u0001`,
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

async function hostRaisesAttention(): Promise<void> {
  await subscribeRuntimeClientEvents(ENV_ID, (event) => emitRuntimeClientWindowEvent(ENV_ID, event))
  const clientEvents = streams.find(
    (stream) => stream.args.method === 'runtime.clientEvents.subscribe'
  )!
  clientEvents.onResponse({
    id: 'runtime.clientEvents.subscribe',
    ok: true,
    result: { type: 'terminalAgentAttention', worktreeId: WT },
    _meta: { runtimeId: RUNTIME_ID }
  })
  await vi.advanceTimersByTimeAsync(0)
}

function liveUpdate(
  stream: Stream,
  snapshotVersion: number,
  tab: RuntimeMobileSessionTerminalClientTab
): void {
  stream.onResponse({
    id: 'session.tabs.subscribeAll',
    ok: true,
    result: { ...makeSnapshot([tab], { snapshotVersion }), type: 'updated' },
    _meta: { runtimeId: RUNTIME_ID }
  })
}

// Each case ends its own turn: the notifier remembers announced ends per pane across cases.
let TURN_END = NOW
let DONE = doneAt(TURN_END)
function doneAt(at: number) {
  return {
    state: 'done',
    updatedAt: at,
    stateStartedAt: at,
    turnEndedAt: at,
    lastAssistantMessage: 'Built it.'
  } as const
}

const titles = (): (string | undefined)[] =>
  dispatch.mock.calls.map(([, event]) => event.terminalTitle)

async function workingThenHidden(): Promise<() => void> {
  const dispose = installMirror()
  await vi.advanceTimersByTimeAsync(0)
  inventory(mirrorStreams()[0]!, 1, surface({ state: 'working' }))
  await vi.advanceTimersByTimeAsync(0)
  setVisible(false)
  return dispose
}

describe('one Stop is one banner while the window is minimized', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
    resetWebSessionTabsSyncTestState()
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notifier only checks that settings loaded.
      settings: {} as never
    })
    visibility.visible = true
    visibility.listeners.clear()
    streams.length = 0
    dispatch.mockClear()
    TURN_END += 60_000
    DONE = doneAt(TURN_END)
    return trackSessionMirrorVisibility()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('a done seen live before the park is not announced again by the wake inventory', async () => {
    const dispose = await workingThenHidden()
    liveUpdate(mirrorStreams()[0]!, 2, surface(DONE))
    await vi.advanceTimersByTimeAsync(500)
    expect(mirrorStreams()[0]!.closed).toBe(true)

    await hostRaisesAttention()
    inventory(mirrorStreams()[1]!, 3, surface(DONE))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(titles()).toEqual(['claude'])
    expect(dispatch.mock.calls[0]![1]).toMatchObject({ paneKey: PANE_KEY })
    dispose()
  })

  it("the host's restatement adding the reply and a failed verdict refreshes the one banner", async () => {
    const dispose = await workingThenHidden()
    await vi.advanceTimersByTimeAsync(500)
    await hostRaisesAttention()
    const woken = mirrorStreams()[1]!
    const { lastAssistantMessage: _text, ...bareDone } = DONE
    inventory(woken, 2, surface(bareDone))
    await vi.advanceTimersByTimeAsync(100)
    const mainAgent = {
      state: 'done' as const,
      outcome: 'failure' as const,
      stateStartedAt: TURN_END
    }
    liveUpdate(
      woken,
      3,
      surface({
        ...bareDone,
        updatedAt: TURN_END + 500,
        lastAssistantMessage: 'The build failed.',
        mainAgent
      })
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(titles()).toEqual(['claude'])
    expect(dispatch.mock.calls[0]![1].agentStatusSnapshot).toMatchObject({
      agentType: 'claude',
      lastAssistantMessage: 'The build failed.',
      mainAgent
    })
    dispose()
  })

  it('a woken stream still announces a turn that ends while it is held', async () => {
    const dispose = await workingThenHidden()
    await vi.advanceTimersByTimeAsync(500)
    await hostRaisesAttention()
    const woken = mirrorStreams()[1]!
    inventory(
      woken,
      2,
      surface({ state: 'waiting', toolName: 'AskUserQuestion', stateStartedAt: NOW + 1_000 })
    )
    await vi.advanceTimersByTimeAsync(100)
    liveUpdate(woken, 3, surface({ state: 'working', stateStartedAt: NOW + 2_000 }))
    await vi.advanceTimersByTimeAsync(100)
    liveUpdate(woken, 4, surface(DONE))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(titles()).toEqual(['claude', 'claude'])
    expect(dispatch.mock.calls.map(([, event]) => event.agentStatusSnapshot?.state)).toEqual([
      'waiting',
      'done'
    ])
    dispose()
  })
})
