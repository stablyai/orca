// After app start the hook lane holds a pane's completions until it has watched that pane work, so
// it never announces a turn that ended before tracking began. A window minimized before the first
// prompt can only learn of the turn from the wake, so the host-stamped wake edge opens the lane
// (#70636).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trackSessionMirrorVisibility } from './session-mirror-attention-wake'
import { replaceRuntimeEnvironmentRevisions } from '../../rpc/environment-revisions/runtime-environment-revision'
import { tagRuntimeSubscriptionReplayResponse } from '../../../../../shared/remote-runtime/rpc/runtime-subscription-replay'
import type { TerminalAgentAttentionEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  advanceRuntimeEnvironmentConnectionGeneration,
  getRuntimeEnvironmentConnectionGeneration
} from '@/store/slices/runtime-status/runtime-status-connection-generation'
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
type Breadcrumb = { cause?: unknown; reason?: unknown; paneKey?: unknown }
const breadcrumbs = vi.hoisted((): Breadcrumb[] => [])
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: (_name: string, data: Breadcrumb) => {
    breadcrumbs.push(data)
  }
}))
let bootstrap: PromiseWithResolvers<RuntimeRpcResponse<unknown>>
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
    terminal: `term_agent_${tabId}`,
    agentStatus: {
      state: 'working',
      prompt: 'build it',
      agentType: 'claude',
      paneKey: `${tabId}:${LEAF_ID}`,
      worktreeId: WT,
      terminalHandle: `term_agent_${tabId}`,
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

function liveUpdate(
  stream: Stream,
  snapshotVersion: number,
  ...tabs: RuntimeMobileSessionTerminalClientTab[]
): void {
  stream.onResponse({
    id: 'session.tabs.subscribeAll',
    ok: true,
    result: { ...makeSnapshot(tabs, { snapshotVersion }), type: 'updated' },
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

const { resetAgentHookCompletionNotificationCoordinators } =
  await import('@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications')

// A done from the previous session: the window hydrates it at start and never sees the pane work.
let PRIOR_END = NOW - 3_600_000

async function startedThenHiddenBeforeFirstPrompt(): Promise<() => void> {
  const dispose = installMirror()
  await vi.advanceTimersByTimeAsync(0)
  inventory(mirrorStreams()[0]!, 1, surface(doneAt(PRIOR_END)))
  await vi.advanceTimersByTimeAsync(0)
  setVisible(false)
  await vi.advanceTimersByTimeAsync(500)
  expect(mirrorStreams()[0]!.closed).toBe(true)
  return dispose
}

function untyped(
  tab: RuntimeMobileSessionTerminalClientTab
): RuntimeMobileSessionTerminalClientTab {
  const { agentType: _agentType, ...agentStatus } = tab.agentStatus!
  return { ...tab, title: 'bash', agentStatus }
}

const refusals = (): Breadcrumb[] =>
  breadcrumbs.filter(
    (crumb) => crumb.cause === 'hook-completion-refused' || crumb.cause === 'hook-attention-refused'
  )

describe('a window minimized before the first prompt', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
    bootstrap = Promise.withResolvers()
    const call = ({ method }: { method: string }) =>
      method === 'session.tabs.listAll'
        ? bootstrap.promise
        : Promise.resolve({ ok: false, error: { message: method } })
    vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
    advanceRuntimeEnvironmentConnectionGeneration(ENV_ID)
    resetWebSessionTabsSyncTestState()
    // App start: the hook lane begins before settings load, then settings hydrate.
    useAppStore.setState({ agentStatusByPaneKey: acceptedAgentStatuses([]), settings: null })
    resetAgentHookCompletionNotificationCoordinators()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notifier only checks that settings loaded.
    useAppStore.setState({ settings: {} as never })
    visibility.visible = true
    visibility.listeners.clear()
    streams.length = 0
    dispatch.mockClear()
    breadcrumbs.length = 0
    TURN_END += 60_000
    DONE = doneAt(TURN_END)
    PRIOR_END -= 60_000
    return trackSessionMirrorVisibility()
  })
  afterEach(() => {
    replaceRuntimeEnvironmentRevisions([])
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const edge = { paneKey: `${HOST_TAB_ID}:${LEAF_ID}`, phase: 'needs-you', at: NOW } as const
  const waiting = () => surface({ state: 'waiting', toolName: 'AskUserQuestion' })
  const stale = () =>
    surface(
      { state: 'waiting', stateStartedAt: NOW - 3_600_000, updatedAt: NOW - 3_600_000 },
      'other'
    )
  const bootstrapWith = (...tabs: RuntimeMobileSessionTerminalClientTab[]) =>
    bootstrap.resolve({
      id: 'session.tabs.listAll',
      ok: true,
      result: { authoritative: true, snapshots: [makeSnapshot(tabs)] },
      _meta: { runtimeId: RUNTIME_ID }
    })
  const announcedPanes = () => dispatch.mock.calls.map(([, event]) => event.paneKey)

  it.each(['live', 'inventory', 'exact'])(
    'keeps a workspace wake past a known stale transition (%s)',
    async (source) => {
      const dispose = installMirror()
      const stream = mirrorStreams()[0]!
      const peer = surface({ state: 'working' }, 'peer')
      inventory(stream, 1, surface(doneAt(NOW - 3_605_000), 'other'), peer)
      await vi.advanceTimersByTimeAsync(100)
      await hostRaisesAttention()
      if (source === 'exact') {
        await hostRaisesAttention({ ...edge, paneKey: `other:${LEAF_ID}`, at: NOW - 3_600_000 })
      }
      if (source === 'inventory') {
        inventory(stream, 2, stale())
      } else {
        liveUpdate(stream, 2, stale(), peer)
      }
      await vi.advanceTimersByTimeAsync(100)
      liveUpdate(stream, 3, stale(), waiting())
      await vi.advanceTimersByTimeAsync(11_000)
      const other = `${toWebTerminalSurfaceTabId('other')}:${LEAF_ID}`
      expect(announcedPanes()).toEqual(source === 'exact' ? [other, PANE_KEY] : [PANE_KEY])
      dispose()
    }
  )

  it.each(['before', 'after', 'expired'])(
    'accepts exact evidence for a live wait during hide grace only within its original hold (%s)',
    async (order) => {
      const dispose = installMirror()
      const stream = mirrorStreams()[0]!
      inventory(stream, 1, surface(doneAt(PRIOR_END)))
      await vi.advanceTimersByTimeAsync(100)
      setVisible(false)
      if (order === 'before') {
        await hostRaisesAttention(edge)
      }
      liveUpdate(stream, 2, waiting())
      await vi.advanceTimersByTimeAsync(100)
      if (order === 'after') {
        await hostRaisesAttention(edge)
      }
      liveUpdate(stream, 3, surface({ ...waiting().agentStatus, updatedAt: NOW + 250 }))
      await vi.advanceTimersByTimeAsync(order === 'expired' ? 9_901 : 100)
      await hostRaisesAttention(edge)
      await vi.advanceTimersByTimeAsync(11_000)
      expect(announcedPanes()).toEqual(order === 'expired' ? [] : [PANE_KEY])
      dispose()
    }
  )

  it.each(['live', 'confirmation'])(
    'spends one workspace notice per distinct edge on %s',
    async (source) => {
      const dispose = installMirror()
      const stream = mirrorStreams()[0]!
      const peer = surface({ state: 'working' }, 'peer')
      if (source === 'live') {
        inventory(stream, 1, peer)
      } else {
        bootstrapWith(waiting(), peer)
      }
      await vi.advanceTimersByTimeAsync(100)
      await hostRaisesAttention()
      await vi.advanceTimersByTimeAsync(100)
      await hostRaisesAttention()
      if (source === 'live') {
        liveUpdate(stream, 2, waiting())
      } else {
        inventory(stream, 1, waiting(), peer)
      }
      await vi.advanceTimersByTimeAsync(200)
      const second = surface(
        { state: 'waiting', stateStartedAt: NOW + 150, updatedAt: NOW + 150 },
        'second'
      )
      liveUpdate(stream, 3, waiting(), second)
      await vi.advanceTimersByTimeAsync(11_000)
      expect(announcedPanes()).toEqual([
        PANE_KEY,
        `${toWebTerminalSurfaceTabId('second')}:${LEAF_ID}`
      ])
      dispose()
    }
  )

  it('keeps a legacy wake when the only pane confirming listAll has no fresh evidence', async () => {
    const dispose = installMirror()
    const stream = mirrorStreams()[0]!
    await hostRaisesAttention()
    bootstrapWith(stale())
    await vi.advanceTimersByTimeAsync(100)
    inventory(stream, 2, stale())
    await vi.advanceTimersByTimeAsync(100)
    expect(announcedPanes()).toEqual([])
    liveUpdate(stream, 3, waiting(), stale())
    await vi.advanceTimersByTimeAsync(11_000)
    expect(announcedPanes()).toEqual([PANE_KEY])
    dispose()
  })

  it.each(['before', 'after'])(
    'confirms a notice %s listAll on the same published version',
    async (order) => {
      const dispose = installMirror()
      const peer = surface({ state: 'working', updatedAt: NOW + 42 }, 'second')
      if (order === 'before') {
        await hostRaisesAttention()
      }
      bootstrapWith(waiting(), peer)
      await vi.advanceTimersByTimeAsync(100)
      if (order === 'after') {
        await hostRaisesAttention()
      }
      expect(announcedPanes()).toEqual([])
      const before = useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)
      inventory(mirrorStreams()[0]!, 1, waiting(), peer)
      await vi.advanceTimersByTimeAsync(11_000)
      expect(useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)).toBe(before)
      expect(announcedPanes()).toEqual([PANE_KEY])
      dispose()
    }
  )

  it('retains a visible notice for a first appearance and rejects a stale one-row update', async () => {
    const dispose = installMirror()
    const stream = mirrorStreams()[0]!
    const at = NOW + 60_000
    inventory(stream, 1, surface({ updatedAt: at }, 'second'))
    await vi.advanceTimersByTimeAsync(100)
    await hostRaisesAttention()
    liveUpdate(stream, 2, surface({ state: 'waiting' }, 'other'))
    await vi.advanceTimersByTimeAsync(100)
    expect(announcedPanes()).toEqual([])
    liveUpdate(stream, 3, surface({ state: 'waiting', updatedAt: at, stateStartedAt: at }))
    await vi.advanceTimersByTimeAsync(11_000)
    expect(announcedPanes()).toEqual([PANE_KEY])
    dispose()
  })

  it.each([false, true])(
    'keeps replay metadata silent until exact evidence (expired %s)',
    async (expired) => {
      const dispose = installMirror()
      const stream = mirrorStreams()[0]!
      inventory(stream, 1, surface({ state: 'working' }))
      await vi.advanceTimersByTimeAsync(100)
      stream.onResponse(
        tagRuntimeSubscriptionReplayResponse({
          id: 'session.tabs.subscribeAll',
          ok: true,
          result: { type: 'updated', ...makeSnapshot([waiting()], { snapshotVersion: 2 }) },
          _meta: { runtimeId: RUNTIME_ID }
        })
      )
      await vi.advanceTimersByTimeAsync(5_000)
      liveUpdate(stream, 3, surface({ ...waiting().agentStatus, updatedAt: NOW + 25 }))
      await vi.advanceTimersByTimeAsync(expired ? 5_001 : 100)
      expect(announcedPanes()).toEqual([])
      await hostRaisesAttention(edge)
      await hostRaisesAttention(edge)
      await vi.advanceTimersByTimeAsync(11_000)
      expect(announcedPanes()).toEqual(expired ? [] : [PANE_KEY])
      dispose()
    }
  )

  it('keeps a workspace notice through a bootstrap with newer work and an hour-old wait', async () => {
    const dispose = installMirror()
    await hostRaisesAttention()
    bootstrapWith(surface({ state: 'working' }), stale())
    await vi.advanceTimersByTimeAsync(100)
    inventory(mirrorStreams()[0]!, 2, waiting(), stale())
    await vi.advanceTimersByTimeAsync(11_000)
    expect(announcedPanes()).toEqual([PANE_KEY])
    dispose()
  })

  it.each([true, false])(
    'requires stream evidence for an isolated legacy bootstrap row (same pane %s)',
    async (samePane) => {
      const dispose = installMirror()
      await hostRaisesAttention()
      bootstrapWith(samePane ? waiting() : stale())
      await vi.advanceTimersByTimeAsync(100)
      expect(announcedPanes()).toEqual([])
      inventory(mirrorStreams()[0]!, 2, waiting(), stale())
      await vi.advanceTimersByTimeAsync(11_000)
      expect(announcedPanes()).toEqual([PANE_KEY])
      dispose()
    }
  )

  it('requires pane evidence when a buffered update overtakes the initial inventory', async () => {
    setVisible(false)
    const dispose = installMirror()
    await hostRaisesAttention(edge)
    const stream = mirrorStreams()[0]!
    inventory(stream, 1, surface({ state: 'working' }), stale())
    liveUpdate(stream, 2, waiting(), stale())
    await vi.advanceTimersByTimeAsync(11_000)
    expect(announcedPanes()).toEqual([PANE_KEY])
    dispose()
  })

  it('accepts an exact notice once when the silent listAll row arrives first', async () => {
    const dispose = installMirror()
    bootstrapWith(waiting(), stale())
    await vi.advanceTimersByTimeAsync(100)
    expect(announcedPanes()).toEqual([])
    await hostRaisesAttention(edge)
    await hostRaisesAttention(edge)
    inventory(mirrorStreams()[0]!, 2, waiting(), stale())
    await vi.advanceTimersByTimeAsync(100)
    liveUpdate(mirrorStreams()[0]!, 3, waiting(), stale())
    await vi.advanceTimersByTimeAsync(11_000)
    expect(announcedPanes()).toEqual([PANE_KEY])
    dispose()
  })

  it.each(['expiry', 'reconnect', 're-pair', 'replacement'])(
    'rejects a late notice after %s',
    async (change) => {
      const dispose = installMirror()
      bootstrapWith(waiting())
      await vi.advanceTimersByTimeAsync(100)
      if (change === 'expiry') {
        await vi.advanceTimersByTimeAsync(10_000)
      } else if (change === 'reconnect') {
        advanceRuntimeEnvironmentConnectionGeneration(ENV_ID)
      } else if (change === 're-pair') {
        replaceRuntimeEnvironmentRevisions([{ id: ENV_ID, createdAt: NOW }])
      } else {
        inventory(mirrorStreams()[0]!, 2, surface({ state: 'working', updatedAt: NOW + 50 }))
        await vi.advanceTimersByTimeAsync(100)
      }
      await hostRaisesAttention(edge)
      await vi.advanceTimersByTimeAsync(11_000)
      expect(announcedPanes()).toEqual([])
      dispose()
    }
  )

  it('only announces the exact live edge in a reconnect response', async () => {
    const dispose = installMirror()
    const stream = mirrorStreams()[0]!
    inventory(stream, 1, surface({ state: 'working' }), surface({ state: 'working' }, 'other'))
    await vi.advanceTimersByTimeAsync(100)
    await hostRaisesAttention(edge)
    const tabs = [waiting(), surface({ state: 'waiting' }, 'other')]
    stream.onResponse(
      tagRuntimeSubscriptionReplayResponse({
        id: 'session.tabs.subscribeAll',
        ok: true,
        result: {
          type: 'snapshots',
          authoritative: true,
          snapshots: [makeSnapshot(tabs, { snapshotVersion: 2 })]
        },
        _meta: { runtimeId: RUNTIME_ID }
      })
    )
    await vi.advanceTimersByTimeAsync(100)
    liveUpdate(stream, 3, ...tabs)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(announcedPanes()).toEqual([PANE_KEY])
    dispose()
  })

  it("announces the woken stream's host-stamped done without having seen the pane work", async () => {
    const dispose = await startedThenHiddenBeforeFirstPrompt()
    await hostRaisesAttention()
    inventory(mirrorStreams()[1]!, 2, surface(DONE))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(titles()).toEqual(['claude'])
    expect(dispatch.mock.calls[0]![1]).toMatchObject({ paneKey: PANE_KEY })
    dispose()
  })

  it('announces a woken host-stamped done whose row names no agent', async () => {
    const dispose = await startedThenHiddenBeforeFirstPrompt()
    await hostRaisesAttention()
    inventory(mirrorStreams()[1]!, 2, untyped(surface(DONE)))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(titles()).toEqual(['Agent'])
    expect(dispatch.mock.calls[0]![1]).toMatchObject({ paneKey: PANE_KEY })
    expect(refusals()).toEqual([])
    dispose()
  })

  it('announces a woken host needs-input whose row names no agent', async () => {
    const dispose = await startedThenHiddenBeforeFirstPrompt()
    await hostRaisesAttention()
    inventory(
      mirrorStreams()[1]!,
      2,
      untyped(surface({ state: 'blocked', toolName: 'Bash', stateStartedAt: TURN_END }))
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(titles()).toEqual(['Agent'])
    expect(dispatch.mock.calls[0]![1]).toMatchObject({
      paneKey: PANE_KEY,
      agentStatusSnapshot: { state: 'blocked' }
    })
    expect(refusals()).toEqual([])
    dispose()
  })

  it("announces a done that ends live on the woken stream's hold", async () => {
    const dispose = await startedThenHiddenBeforeFirstPrompt()
    await hostRaisesAttention()
    const woken = mirrorStreams()[1]!
    inventory(woken, 2, surface(doneAt(PRIOR_END)))
    await vi.advanceTimersByTimeAsync(100)
    liveUpdate(woken, 3, surface(DONE))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(titles()).toEqual(['claude'])
    dispose()
  })

  it('does not announce the previous session done the wake inventory restates', async () => {
    const dispose = await startedThenHiddenBeforeFirstPrompt()
    await hostRaisesAttention()
    inventory(mirrorStreams()[1]!, 2, surface(doneAt(PRIOR_END)))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dispatch).not.toHaveBeenCalled()
    dispose()
  })

  it('keeps a done without the host turn-end stamp held until the pane is seen working', async () => {
    const dispose = await startedThenHiddenBeforeFirstPrompt()
    await hostRaisesAttention()
    const { turnEndedAt: _end, ...unstamped } = DONE
    inventory(mirrorStreams()[1]!, 2, surface(unstamped))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dispatch).not.toHaveBeenCalled()
    dispose()
  })

  it('keeps a visible live done held until the pane is seen working', async () => {
    const dispose = installMirror()
    await vi.advanceTimersByTimeAsync(0)
    const stream = mirrorStreams()[0]!
    inventory(stream, 1, surface(doneAt(PRIOR_END)))
    await vi.advanceTimersByTimeAsync(0)
    liveUpdate(stream, 2, surface(DONE))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dispatch).not.toHaveBeenCalled()
    dispose()
  })

  it('leaves a breadcrumb when the pane refuses a hook end it has no agent evidence for', async () => {
    // Settings loaded before the lane began: no fresh-working gate, only the coordinator's own.
    resetAgentHookCompletionNotificationCoordinators()
    const dispose = installMirror()
    await vi.advanceTimersByTimeAsync(0)
    const stream = mirrorStreams()[0]!
    inventory(stream, 1, untyped(surface(doneAt(PRIOR_END))))
    await vi.advanceTimersByTimeAsync(0)
    liveUpdate(stream, 2, untyped(surface(DONE)))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dispatch).not.toHaveBeenCalled()
    expect(refusals()).toEqual([
      expect.objectContaining({
        cause: 'hook-completion-refused',
        reason: 'no-agent-evidence',
        paneKey: PANE_KEY
      })
    ])
    dispose()
  })

  it('reports a restated refused needs-input once', async () => {
    resetAgentHookCompletionNotificationCoordinators()
    const dispose = installMirror()
    await vi.advanceTimersByTimeAsync(0)
    const stream = mirrorStreams()[0]!
    inventory(stream, 1, untyped(surface(doneAt(PRIOR_END))))
    await vi.advanceTimersByTimeAsync(0)
    const blocked = { state: 'blocked', toolName: 'Bash', stateStartedAt: TURN_END } as const
    for (let version = 2; version <= 7; version += 1) {
      liveUpdate(stream, version, untyped(surface({ ...blocked, updatedAt: TURN_END + version })))
      await vi.advanceTimersByTimeAsync(1_000)
    }
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dispatch).not.toHaveBeenCalled()
    expect(refusals()).toEqual([
      expect.objectContaining({
        cause: 'hook-attention-refused',
        reason: 'no-agent-evidence',
        paneKey: PANE_KEY
      })
    ])
    dispose()
  })

  for (const [first, then] of [
    ['untyped', 'claude'],
    ['claude', 'untyped']
  ] as const) {
    it(`one needs-input alert when a ${first} woken row is restated live as ${then}`, async () => {
      const dispose = await startedThenHiddenBeforeFirstPrompt()
      await hostRaisesAttention()
      const woken = mirrorStreams()[1]!
      const blocked = { state: 'blocked', toolName: 'Bash', stateStartedAt: TURN_END } as const
      const row = (agent: 'untyped' | 'claude', updatedAt: number) => {
        const tab = surface({ ...blocked, updatedAt })
        return agent === 'untyped' ? untyped(tab) : tab
      }
      inventory(woken, 2, row(first, TURN_END))
      await vi.advanceTimersByTimeAsync(8_000)
      liveUpdate(woken, 3, row(then, TURN_END + 8_000))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(dispatch).toHaveBeenCalledTimes(1)
      expect(dispatch.mock.calls[0]![1].agentStatusSnapshot).toMatchObject({ state: 'blocked' })
      dispose()
    })
  }
})
