import { afterEach, expect, it, vi } from 'vitest'
import { KeyedDeadlines } from '../../../../shared/collections/keyed-deadlines'
import { indexAccountUsageObservations } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { switchTargetHold } from '../../agent-session/installation/switch-target-hold'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import type { LimitUsage } from './terminal-limit-eligibility'
import type { TerminalOutcomeEntry } from './terminal-outcome-tracking'
import { TerminalUsageLimit, type TerminalUsageLimitDeps } from './terminal-usage-limit'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'
import { TerminalWaitingQueue } from './terminal-waiting-queue'

// STA-29587 (#69137, #71514): rescheduling every retained pane on admission and completion repeated host work.
const drain = () => vi.advanceTimersByTimeAsync(0)
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function fixtures() {
  vi.useFakeTimers({ now: NOW })
  const rows = new Map<string, ReturnType<typeof makeRow>>()
  const panes = new Map<string, AutomaticSwitchTerminalPane>()
  const settings: Partial<AccountSwitchSettings> = { activeCodexManagedAccountId: 'a' }
  const restart = vi.fn(async () => ({ ok: true as const, ptyId: 'replacement' }))
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => false,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: restart
  })
  const warm = vi.fn(async () => true)
  const lookup = vi.fn((key: string) => panes.get(key) ?? null)
  const adapter: AutomaticSwitchAdapter = {
    provider: 'codex',
    label: 'Codex',
    after: () => 0,
    idle: () => true,
    stateKey: () => '',
    switch: async ({ cuts: [cut] }) => ({ reasons: [{ cut, reason: 'no-other-account' }] }),
    terminal: {
      agents: ['codex'],
      resumes: true,
      hostAccount: () => 'a',
      paneAccount: () => 'a',
      panes: async () => [...panes.values()],
      paneForKey: lookup,
      warm,
      limit: () => ({ resetsAt: NOW + 10_000 })
    }
  }
  const deps: TerminalUsageLimitDeps = {
    adapters: () => new Map([['codex', adapter]]),
    isSwitchingEnabled: () => true,
    paneMover: () => mover,
    hostLaunchHome: vi.fn(async () => ({ variable: 'CODEX_HOME' as const, path: '/tmp/a' })),
    readHookRow: (key) => rows.get(key) ?? null,
    phaseOf: () => 'done',
    readCooldowns: (p) => settings.accountCooldowns?.[p],
    now: Date.now,
    setTimer: vi.fn((run, ms) => {
      const timer = setTimeout(run, ms).unref()
      return { cancel: () => clearTimeout(timer) }
    })
  }
  const pane = (i: number) => {
    const paneKey = `p:${i}`
    const row = makeRow({ paneKey, agentType: 'codex' })
    rows.set(paneKey, row)
    panes.set(paneKey, { agent: 'codex', paneKey, pty: makePty(paneKey), session: null })
    return row
  }
  return { adapter, deps, pane, settings, warm, lookup, restart }
}

const unmoved = Promise.resolve({ outcome: 'unmoved' as const })
const outcome = (stateStartedAt: number) => ({
  stateStartedAt,
  turnEndedAt: stateStartedAt,
  promise: unmoved
})

function measuredOutcomes() {
  const map = new Map<string, TerminalOutcomeEntry>()
  const get = vi.spyOn(map, 'get')
  let walked = 0
  const visit = <T>(value: T) => {
    walked++
    return value
  }
  for (const method of ['keys', 'values', 'entries', Symbol.iterator] as const) {
    const iterate = map[method].bind(map)
    Object.defineProperty(map, method, { value: () => iterate().map(visit) })
  }
  const forEach = map.forEach.bind(map)
  map.forEach = (callback, receiver) =>
    forEach((value, key) => callback.call(receiver, visit(value), key, map))
  return {
    map,
    accesses: () => get.mock.calls.length + walked,
    reset: () => {
      get.mockClear()
      walked = 0
    }
  }
}

it.each([100, 500])('bounds queue work for %i waiting panes', async (size) => {
  const { adapter, deps, pane, settings, restart } = fixtures()
  const reads = measuredOutcomes()
  const operations = [
    vi.spyOn(KeyedDeadlines.prototype, 'set'),
    vi.spyOn(KeyedDeadlines.prototype, 'delete'),
    vi.spyOn(KeyedDeadlines.prototype, 'takeDue')
  ]
  const peek = vi.spyOn(KeyedDeadlines.prototype, 'next', 'get')
  const wake = vi.fn(async (stop: Parameters<TerminalWaitingQueue['retain']>[0]) =>
    queue.retain(stop)
  )
  const queue = new TerminalWaitingQueue(reads.map, new Set(), deps, wake)
  queue.settings = vi.fn(() => settings)
  queue.refresh()
  expect(queue.settings).not.toHaveBeenCalled()
  const bounds = (count: number) => {
    expect(reads.accesses()).toBeLessThanOrEqual(32 * count)
    expect(operations.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBeLessThanOrEqual(
      8 * count
    )
    expect(peek.mock.calls.length).toBeLessThanOrEqual(16 * count)
    reads.reset()
    operations.forEach((spy) => spy.mockClear())
    peek.mockClear()
  }
  for (let i = 0; i < size; i++) {
    const row = pane(i)
    const entry = outcome(row.stateStartedAt)
    reads.map.set(row.paneKey, entry)
    const reset = NOW + 5_000 + (i === 0 ? 0 : size - i)
    queue.retain(queue.begin(row, adapter, { resetsAt: reset }, entry))
  }
  await drain()
  bounds(size)
  vi.mocked(deps.setTimer!).mockClear()
  settings.accountCooldowns = { codex: { a: NOW + 30_000 } }
  queue.refresh()
  await drain()
  expect(wake).toHaveBeenCalledTimes(size)
  expect(restart).not.toHaveBeenCalled()
  expect(deps.setTimer).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(1)
  bounds(size)
  wake.mockClear()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(wake).toHaveBeenCalledTimes(1)
  bounds(1)
  queue.clearAll()
  bounds(size)
  expect(vi.getTimerCount()).toBe(0)
})

it('coalesces deferred retries and ignores equivalent full snapshots and deltas', async () => {
  const { adapter, deps, pane, settings, warm, lookup, restart } = fixtures()
  let revision = 0
  let window = {
    usedPercent: 100,
    resetsAt: NOW + 10_000,
    windowMinutes: 300,
    resetDescription: null
  }
  const reading = (): ProviderRateLimits => ({
    provider: 'codex',
    status: 'ok',
    error: null,
    updatedAt: NOW + revision,
    weekly: null,
    session: { ...window, usedPercent: window.usedPercent + (revision % 2) },
    planType: revision % 2 ? 'plus' : 'pro',
    usageMetadata: { readingAccount: { accountId: 'a', runtime: 'host', wslDistro: null } }
  })
  const fullRelay = vi.fn()
  const deltaRelay = vi.fn()
  const usage: LimitUsage = {
    cachedUsageRevision: () => revision,
    cachedAccountUsage: () => indexAccountUsageObservations(reading(), []),
    cachedAntigravityAccounts: () => [],
    onStateChange: vi.fn((listener) => {
      fullRelay.mockImplementation(listener)
      return () => fullRelay.mockReset()
    }),
    onUsageChange: vi.fn((listener) => {
      deltaRelay.mockImplementation(listener)
      return () => deltaRelay.mockReset()
    })
  }
  deps.usageService = () => usage
  adapter.targetHold = switchTargetHold(
    'codex',
    () => settings,
    () => usage
  )
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const blocked = adapter.switch
  const switchAccount = vi.spyOn(adapter, 'switch')
  for (const barrier of [first.promise, second.promise]) {
    switchAccount.mockImplementationOnce(async (request) => {
      await barrier
      return blocked(request)
    })
  }
  const trigger = new TerminalUsageLimit(deps)
  const stop = ({ paneKey }: ReturnType<typeof pane>) => trigger.observe(movedToDone({ paneKey }))
  trigger.bindAvailability(
    () => settings,
    () => undefined
  )
  stop(pane(0))
  stop(pane(1))
  await drain()
  const delta = (provider = 'codex') =>
    deltaRelay([{ provider, accountId: null, isFetching: false, rateLimits: reading() }])
  const calls = () =>
    [warm, lookup, restart, deps.hostLaunchHome, deps.setTimer, switchAccount].map(
      (spy) => vi.mocked(spy!).mock.calls.length
    )
  const noise = async () => {
    const work = calls()
    for (let i = 0; i < 20; i++) {
      revision++
      fullRelay()
      revision++
      delta()
    }
    await drain()
    expect(calls()).toEqual(work)
  }
  await noise()
  first.resolve()
  await drain()
  await noise()
  window = { ...window, usedPercent: 60 }
  revision++
  delta('claude')
  await drain()
  expect(switchAccount).toHaveBeenCalledTimes(1)
  delta()
  fullRelay()
  await drain()
  expect(
    [switchAccount, deps.hostLaunchHome].map((spy) => vi.mocked(spy).mock.calls.length)
  ).toEqual([2, 2])
  await noise()
  second.resolve()
  await drain()
  expect(switchAccount).toHaveBeenCalledTimes(2)
  expect(usage.onStateChange).toHaveBeenCalledTimes(1)
  expect(usage.onUsageChange).toHaveBeenCalledTimes(1)
  trigger.dispose()
})

it('consumes coincident deadlines before dispatch and ignores a replaced timer', async () => {
  const { adapter, deps, pane, settings } = fixtures()
  const outcomes = new Map<string, TerminalOutcomeEntry>()
  const slow = Promise.withResolvers<void>()
  const wakes: string[] = []
  const queue = new TerminalWaitingQueue(outcomes, new Set(), deps, async (stop) => {
    wakes.push(stop.row.paneKey)
    if (stop.row.paneKey === 'p:2') {
      await slow.promise
    }
    queue.retain(stop)
  })
  queue.settings = () => settings
  const retain = (id: number, resetsAt?: number) => {
    const row = pane(id)
    const entry = outcome(row.stateStartedAt)
    outcomes.set(row.paneKey, entry)
    queue.retain(queue.begin(row, adapter, { resetsAt }, entry))
  }
  retain(0, NOW + 4_000_000_000)
  expect(deps.setTimer).toHaveBeenLastCalledWith(expect.any(Function), 2_147_483_647)
  retain(1, NOW + 7)
  const [stale] = vi.mocked(deps.setTimer!).mock.lastCall!
  retain(2, NOW + 12)
  queue.retire('p:1')
  expect(deps.setTimer).toHaveBeenLastCalledWith(expect.any(Function), 12)
  queue.clearAll()
  settings.accountCooldowns = { codex: { a: NOW + 12 } }
  retain(2, NOW + 12)
  retain(3, NOW + 12)
  stale()
  vi.setSystemTime(NOW + 12)
  queue.refresh()
  await drain()
  expect([...wakes].sort()).toEqual(['p:2', 'p:3'])
  slow.resolve()
  await drain()
  expect(wakes).toHaveLength(2)
  queue.clearAll()
  expect(vi.getTimerCount()).toBe(0)
})
