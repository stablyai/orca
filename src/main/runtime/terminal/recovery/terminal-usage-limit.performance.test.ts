import { expect, it, vi } from 'vitest'
import { managedSwitchHistory } from '../../../providers/accounts/account-refusals'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { paneRestartMover } from './terminal-usage-limit-restart-cases.test-fixture'
import { offHostLimitRecorder, type CooldownStore } from './terminal-usage-limit-cooldown'
import { TerminalUsageLimit } from './terminal-usage-limit'
import { makeOnwardTestAdapter, type AccountPane } from './terminal-usage-limit-gate.test-fixture'
import { detectClaudeTerminalUsageLimit } from './terminal-usage-limit-detect'
import {
  heldLimit,
  heldEnd,
  PANE_KEY,
  makePty,
  makeRow,
  movedToDone,
  NOW
} from './terminal-usage-limit.test-fixture'

import { TerminalAgentPhonePush } from '../../push/notifications/terminal-agent-phone-push'
import { sendAgentStatusToFullWindows } from '../../../startup/main-window/main-window-agent-status'
import {
  failedTerminalTurn,
  type RuntimeClientEvent,
  type TerminalSwitchFailure
} from '#shared/remote-runtime/session-graph/runtime-client-events'

const routes = vi.hoisted(() => ({
  list: vi.fn(() => []),
  send: vi.fn(),
  keyed: vi.fn(),
  wake: vi.fn(),
  order: Array<string>(),
  paired: (_host: string, _event: RuntimeClientEvent) => {}
}))
vi.mock('../../../window/app-window-registry', () => ({
  appWindowByKey: () => {
    routes.keyed()
    return { window: { webContents: { send: routes.send } } }
  },
  fullAppWindows: routes.list
}))
vi.mock('../../../window/app-window-routing', () => ({}))
vi.mock('../../../startup/main-process-state', () => ({ mainProcessState: { core: {} } }))
vi.mock('../../../agent-hooks/server/agent-hook-server', () => ({}))
vi.mock('../../../window/window-title-status', () => ({}))
vi.mock('@/components/terminal-pane/notifications/dispatch-terminal-notification', () => ({
  dispatchSwitchFailure: (failure: TerminalSwitchFailure) => {
    routes.order.push(failure.paneKey)
    return failedTerminalTurn(failure)
  }
}))
vi.mock('@/app-shell/ipc-events/runtime-events/runtime-client-events-sync', () => ({
  createRuntimeClientEventsSync: ({ onEvent }: { onEvent: typeof routes.paired }) => {
    routes.paired = onEvent
    return { sync: vi.fn(), stop: vi.fn() }
  }
}))
vi.mock('@/runtime/web-session-tabs-sync/subscriptions/session-mirror-attention-wake', () => ({
  wakeSessionMirrorsForAgentAttention: routes.wake
}))
vi.mock('@/app-shell/ipc-events/agent-status/agent-status-event-applicator', () => ({
  createAgentStatusEventApplicator: () => (_: unknown, batch?: unknown) => {
    if (batch) {
      routes.order.push('status')
    }
    return 'applied'
  }
}))
vi.mock('@/hooks/ipc-events/agent-status/agent-status-pane-routing-index', () => ({
  createAgentStatusPaneRoutingIndex: () => routes.order.push('batch')
}))

const base = '../../../../renderer/src/app-shell/ipc-events'
type Stop = () => void
const { registerAgentStatusIpcBridge } = await vi.importActual<{
  registerAgentStatusIpcBridge: (unsubs: Stop[]) => {
    disposeAsyncState: Stop
    unsubscribeStore: Stop
  }
}>(`${base}/agent-status/agent-status-ipc-bridge`)
const { registerRuntimeClientIpcBridge } = await vi.importActual<{
  registerRuntimeClientIpcBridge: (unsubs: Stop[], runtime: object) => Stop
}>(`${base}/runtime-events/runtime-client-ipc-bridge`)

const { useAppStore } = await vi.importActual<{
  useAppStore: {
    getState(): { terminalLayoutsByTabId: object; ptyIdsByTabId: object }
    setState(state: object): void
  }
}>('@/store')

// #87964: one released burst must not scan windows, prepare unused phone text or wake parked mirrors.
it.each([
  [10, 1],
  [100, 100]
])('routes %i terminal switch failures once with %i splits', (count, splits) => {
  vi.clearAllMocks()
  routes.order.length = 0
  const unsubs: Stop[] = []
  let phone!: (event: RuntimeClientEvent) => void
  let owned = true
  const labels = vi.fn(() => ({}))
  const pushes = vi.fn()
  const failure = {
    paneKey: PANE_KEY,
    worktreeId: 'work',
    receivedAt: NOW,
    stateStartedAt: NOW,
    reason: 'Limit'
  }
  const notice = { type: 'terminalAgentAttention', worktreeId: 'work' } as const
  const event = { ...notice, switchFailure: failure }
  new TerminalAgentPhonePush({
    hasWindow: () => owned,
    readWorkspaceLabels: labels,
    dispatch: pushes,
    onClientEvent: (listener) => {
      phone = listener
      return vi.fn()
    },
    readNotificationSettings: () => undefined,
    readOrchestration: () => undefined,
    readTerminalTitle: () => null,
    readHookRow: () => null,
    isWorkspaceMuted: () => false,
    setTimer: () => {
      throw new Error('Unexpected phone timer')
    },
    onHostStop: () => vi.fn(),
    now: () => NOW
  })
  const onSet = vi.fn((_listen: (row: ReturnType<typeof makeRow>) => void) => vi.fn())
  const onSwitchFailure = vi.fn((_listen: (failure: TerminalSwitchFailure) => void) => vi.fn())
  vi.useFakeTimers()
  vi.stubGlobal('window', { api: { agentStatus: { onSet, onSwitchFailure } } })
  try {
    const bridge = registerAgentStatusIpcBridge(unsubs)
    unsubs.push(
      bridge.disposeAsyncState,
      bridge.unsubscribeStore,
      registerRuntimeClientIpcBridge(unsubs, {})
    )
    phone(event)
    sendAgentStatusToFullWindows({ ...failure, switchFailure: true }, undefined, null)
    const { terminalLayoutsByTabId, ptyIdsByTabId } = useAppStore.getState()
    const tab = 'web-terminal-tab-1'
    const leaf = PANE_KEY.split(':')[1]
    const pty = 'remote:host@@target'
    let siblingReads = 0
    const ids = new Proxy([...Array<string>(splits - 1).fill('other'), pty], {
      get(target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          siblingReads++
        }
        return Reflect.get(target, key)
      }
    })
    useAppStore.setState({
      terminalLayoutsByTabId: { [tab]: { root: null, ptyIdsByLeafId: { [leaf]: pty } } },
      ptyIdsByTabId: { [tab]: ids }
    })
    try {
      routes.paired('host', event)
      expect(routes.order.splice(0)).toEqual([`${tab}:${leaf}`])
      expect(siblingReads).toBe(0)
    } finally {
      useAppStore.setState({ terminalLayoutsByTabId, ptyIdsByTabId })
    }
    const set = onSet.mock.calls[0][0]
    const release = onSwitchFailure.mock.calls[0][0]
    set(makeRow())
    const keys = Array.from({ length: count }, (_, i) => `pane-${i}`)
    let reads = 0
    for (const paneKey of keys) {
      set({
        ...makeRow(),
        get paneKey() {
          reads++
          return paneKey
        }
      })
    }
    reads = 0
    for (const paneKey of keys) {
      release({ ...failure, paneKey })
    }
    vi.advanceTimersByTime(33)
    expect(reads).toBe(0)
    expect(routes.order).toEqual(['batch', ...keys.map(() => 'status'), ...keys])
    expect(routes.keyed).toHaveBeenCalledTimes(1)
    expect(routes.list).not.toHaveBeenCalled()
    expect(routes.send).toHaveBeenCalledTimes(1)
    expect(routes.wake).not.toHaveBeenCalled()
    expect(labels).not.toHaveBeenCalled()
    expect(pushes).not.toHaveBeenCalled()
    owned = false
    phone(event)
    phone(event)
    routes.paired('host', notice)
    expect(labels).toHaveBeenCalledTimes(1)
    expect(pushes).toHaveBeenCalledTimes(1)
    expect(routes.wake).toHaveBeenCalledTimes(1)
  } finally {
    unsubs.forEach((stop) => stop())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

// PR #84263: each waiter used to rebuild the failed switch’s exclusion set.
it.each([
  ['nested histories', 300, 9, NOW + 3600_000, 10, 45],
  ['refusal expires during the failed switch', 2, 1, NOW + 1, 2, 1]
] as const)(
  'shares only the failed switch’s exclusions for %s',
  async (_, count, depth, refusalEndsAt, roundsExpected, calls) => {
    const keys = Array.from({ length: count }, (_, i) => `tab-${i}:leaf-${i}`)
    const resetsAt = NOW + 3600_000
    let now = NOW
    const refused = Array.from({ length: depth }, (_, i) => ({
      id: String(i + 1),
      turnEndedAt: NOW - 5000,
      resetsAt: refusalEndsAt
    }))
    const history = managedSwitchHistory(
      'claude',
      () => ({ automaticAccountSwitching: true }),
      () => null
    )
    const standing = vi.fn(history.standing)
    let rounds = 0
    const adapter: AutomaticSwitchAdapter = {
      provider: 'claude',
      label: 'Claude',
      after: history.after,
      standing,
      idle: () => true,
      stateKey: () => 'k',
      terminal: {
        agents: ['claude'],
        resumes: true,
        limit: (row) => {
          const start = keys.indexOf(row.paneKey)
          return { resetsAt, refused: start < depth ? refused.slice(start) : undefined }
        },
        panes: async () => [],
        paneForKey: (paneKey) => ({
          agent: 'claude',
          paneKey,
          pty: makePty(paneKey),
          session: null
        }),
        paneAccount: () => '0',
        hostAccount: () => '0',
        paneStillMoves: () => true
      },
      switch: async ({ cuts }) => {
        rounds++
        now++
        return { reasons: cuts.map((cut) => ({ cut, reason: 'all-cooling-down' })) }
      }
    }
    const mover = paneRestartMover(() => true, [], new Map())
    const limits = new TerminalUsageLimit({
      isSwitchingEnabled: () => true,
      adapters: () => new Map([['claude', adapter]]),
      paneMover: () => mover,
      hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
      readHookRow: (paneKey) => makeRow({ paneKey }),
      phaseOf: () => 'done',
      readCooldowns: () => undefined,
      now: () => now
    })
    for (const paneKey of keys) {
      limits.observe(movedToDone({ paneKey }))
    }
    await Promise.all(keys.map((key) => limits.awaitLimitSwitch(key, NOW - 1000)))
    expect(rounds).toBe(roundsExpected)
    expect(standing.mock.calls.length).toBeLessThanOrEqual(calls)
  }
)

// PR #84963: each terminal reporting the same Antigravity limit saved settings again.
it('saves one Antigravity cooldown for 300 terminals on the same limit', () => {
  let saves = 0
  const settings = {}
  const store: CooldownStore = {
    getSettings: () => settings,
    updateSettings: (patch) => {
      saves++
      Object.assign(settings, patch)
    }
  }
  const record = offHostLimitRecorder(() => store, 'antigravity')
  for (let i = 0; i < 300; i++) {
    record('b', NOW + 3600_000, NOW + i, 'gemini')
  }
  expect(saves).toBe(1)
})

function alertHarness(count: number, row: ReturnType<typeof makeRow>) {
  const panes = new Map<string, AccountPane>()
  for (let i = 0; i < count; i++) {
    const key = i ? `pane-${i}` : PANE_KEY
    panes.set(key, {
      agent: 'claude',
      paneKey: key,
      pty: makePty(key),
      session: null,
      account: 'a'
    })
  }
  let reads = 0,
    scans = 0,
    attempts = 0
  const adapter = makeOnwardTestAdapter({
    provider: 'claude',
    host: () => 'a',
    limit: detectClaudeTerminalUsageLimit,
    panes: () => {
      scans++
      return [...panes.values()]
    },
    paneForKey: (key) => panes.get(key) ?? null,
    onSwitch: (cut) => {
      attempts++
      return { reasons: [{ cut, reason: 'all-cooling-down' }] }
    }
  })
  const mover = paneRestartMover(() => true, [], new Map())
  const limits = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => new Map([['claude', adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: () => {
      reads++
      return row
    },
    phaseOf: () => (row.state === 'working' ? 'working' : 'done'),
    readCooldowns: () => undefined,
    now: () => NOW
  })
  return { limits, counts: () => ({ reads, scans, attempts }) }
}

// PR #87595: repeated failed-turn notices must not scan other panes or restart a switch.
it.each([300, 3000])('checks only the failed terminal among %i panes', async (count) => {
  const row = heldLimit()
  const { limits, counts } = alertHarness(count, row)
  limits.observe(heldEnd, row)
  await limits.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
  const before = counts().reads
  for (let i = 0; i < 100; i++) {
    limits.observe(heldEnd)
  }
  expect(counts()).toEqual({ reads: before + 100, scans: 0, attempts: 1 })
})

it.each([10, 100])('releases one alert without scanning %i panes', async (count) => {
  const row = makeRow()
  const { limits, counts } = alertHarness(count, row)
  const alerts: string[] = []
  limits.releaseAlert = (failure) => alerts.push(failure.reason)
  limits.observe(movedToDone(), row)
  expect(limits.alertStamp(row)).toBe(row.stateStartedAt)
  await limits.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
  expect(alerts).toHaveLength(1)
  expect(counts()).toEqual({ reads: 4, scans: 0, attempts: 1 })
})
