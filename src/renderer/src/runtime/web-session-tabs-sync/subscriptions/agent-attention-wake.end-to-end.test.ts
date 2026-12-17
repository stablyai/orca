// A hidden window hears a remote agent's finish and its need for input while minimized: the host's
// terminalAgentAttention client event wakes that host's parked session mirror, and the woken
// inventory carries the edge to the notifier (#70636).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { tagRuntimeSubscriptionReplayResponse } from '../../../../../shared/remote-runtime/rpc/runtime-subscription-replay'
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
    runtimeSessionMirrorEnvironmentKey: `${ENV_ID}\u0001\u00011\u0001`,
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

describe('agent attention while the window is minimized', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
    resetWebSessionTabsSyncTestState()
    // Each case starts from a window that has seen nothing of this pane.
    useAppStore.setState({ agentStatusByPaneKey: acceptedAgentStatuses([]) })
    visibility.visible = true
    visibility.listeners.clear()
    streams.length = 0
    observe.mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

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
    woken.onResponse({
      id: 'session.tabs.subscribeAll',
      ok: true,
      result: {
        type: 'snapshots',
        authoritative: true,
        snapshots: [
          makeSnapshot(
            [
              surface({
                state: 'done',
                lastAssistantMessage: 'Done yesterday.',
                updatedAt: longAgo,
                stateStartedAt: longAgo
              })
            ],
            { snapshotVersion: 1 }
          )
        ]
      },
      _meta: { runtimeId: RUNTIME_ID }
    })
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

  async function startScopedWake() {
    const dispose = await minimizedAfter()
    const alert = (noticeId: string, previousNoticeId?: string) =>
      emitRuntimeClientWindowEvent(ENV_ID, {
        type: 'terminalAgentAttention',
        worktreeId: WT,
        noticeId,
        previousNoticeId
      })
    alert('first')
    await vi.advanceTimersByTimeAsync(0)
    inventory(mirrorStreams()[1]!, 2, surface({ state: 'working' }))
    await vi.advanceTimersByTimeAsync(10_000)
    observe.mockClear()
    alert('second', 'first')
    await vi.advanceTimersByTimeAsync(0)
    const scoped = streams.at(-1)!
    expect(scoped.args.method).toBe('session.tabs.subscribe')
    return { dispose, scoped }
  }

  it('keeps a wake pending until the host affirms the workspace contents', async () => {
    const { dispose, scoped } = await startScopedWake()
    scoped.onResponse({
      id: 'unpublished',
      ok: true,
      result: {
        type: 'snapshot',
        ...makeSnapshot([], {
          snapshotVersion: 0,
          publicationEpoch: UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH
        })
      },
      _meta: { runtimeId: RUNTIME_ID }
    })
    await vi.advanceTimersByTimeAsync(6_000)
    const fallback = mirrorStreams()[2]
    if (fallback) {
      inventory(
        fallback,
        3,
        surface({
          state: 'waiting',
          toolName: 'AskUserQuestion',
          stateStartedAt: NOW + 11_000,
          updatedAt: NOW + 11_000
        })
      )
    }
    await vi.advanceTimersByTimeAsync(4_000)
    dispose()
    expect(useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('waiting')
  })

  it.each(['silent', 'ended'])(
    'accepts a delayed fallback when the scope is %s and fences frames after parking',
    async (scope) => {
      const { dispose, scoped } = await startScopedWake()
      await vi.advanceTimersByTimeAsync(4_500)
      if (scope === 'ended') {
        scoped.onResponse({
          id: 'scoped',
          ok: true,
          result: { type: 'end' },
          _meta: { runtimeId: RUNTIME_ID }
        })
      }
      await vi.advanceTimersByTimeAsync(6_500)
      const fallback = mirrorStreams()[2]!
      inventory(fallback, 3, surface({ state: 'blocked', stateStartedAt: NOW + 11_000 }))
      await vi.advanceTimersByTimeAsync(4_001)
      inventory(fallback, 4, surface({ state: 'working' }))
      await vi.advanceTimersByTimeAsync(0)
      dispose()
      expect(useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('blocked')
    }
  )

  async function scopedWake() {
    const { dispose, scoped } = await startScopedWake()
    const row = surface({
      state: 'waiting',
      toolName: 'AskUserQuestion',
      stateStartedAt: NOW + 11_000,
      updatedAt: NOW + 11_000
    })
    const snapshot = makeSnapshot([row], { snapshotVersion: 3 })
    const response = {
      id: 'scoped',
      ok: true,
      result: { type: 'snapshot', ...snapshot },
      _meta: { runtimeId: RUNTIME_ID }
    } as const
    scoped.onResponse(response)
    await vi.advanceTimersByTimeAsync(0)
    expect(observe).toHaveBeenCalledTimes(1)
    expect(observe.mock.calls[0]![0]).not.toHaveProperty('seedOnly')
    return { dispose, scoped, response, row }
  }

  it('applies a scoped wake once and fences it after promotion to a visible inventory', async () => {
    const { dispose, scoped, response, row } = await scopedWake()
    setVisible(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(scoped.closed).toBe(true)
    inventory(mirrorStreams()[2]!, 3, row)
    scoped.onResponse({
      ...response,
      result: {
        type: 'updated',
        ...makeSnapshot([surface({ state: 'blocked' })], { snapshotVersion: 4 })
      }
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(observe).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('waiting')
    dispose()
  })

  it('recovers a missed workspace during scoped replay without repeating the alert or extending the hold', async () => {
    const { dispose, scoped, response, row } = await scopedWake()
    await vi.advanceTimersByTimeAsync(6_000)
    scoped.onResponse(tagRuntimeSubscriptionReplayResponse(response))
    await vi.advanceTimersByTimeAsync(0)
    mirrorStreams()[2]!.onResponse({
      id: 'failed-replacement',
      ok: true,
      result: { type: 'end' },
      _meta: { runtimeId: RUNTIME_ID }
    })
    await vi.advanceTimersByTimeAsync(2_000)
    const catchUp = mirrorStreams()[3]!
    const other = 'host-tab-2'
    const otherPane = `${toWebTerminalSurfaceTabId(other)}:${LEAF_ID}`
    const worktree = 'repo::/other'
    const missed: RuntimeMobileSessionTerminalClientTab = {
      ...row,
      id: `${other}::${LEAF_ID}`,
      parentTabId: other,
      status: 'ready',
      terminal: 'term_other',
      agentStatus: {
        ...row.agentStatus!,
        paneKey: `${other}:${LEAF_ID}`,
        worktreeId: worktree,
        terminalHandle: 'term_other'
      }
    }
    catchUp.onResponse({
      id: 'catch-up',
      ok: true,
      result: {
        type: 'snapshots',
        authoritative: true,
        snapshots: [
          makeSnapshot([row], { snapshotVersion: 3 }),
          makeSnapshot([missed], { worktree })
        ]
      },
      _meta: { runtimeId: RUNTIME_ID }
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().agentStatusByPaneKey.get(otherPane)?.state).toBe('waiting')
    expect(observe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(catchUp.closed).toBe(true)
    dispose()
  })
})
