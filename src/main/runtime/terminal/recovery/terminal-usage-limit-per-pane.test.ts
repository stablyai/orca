import * as fs from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { DEFAULT_ACCOUNT_COOLDOWN_MS } from '../../../../shared/settings/host-owned-settings'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  detectClaudeTerminalUsageLimit,
  detectCodexTerminalUsageLimit
} from './terminal-usage-limit-detect'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit, type TerminalUsageLimitDeps } from './terminal-usage-limit'
import { TerminalWaitingQueue } from './terminal-waiting-queue'
import { subscribeTerminalLimitAvailability } from './terminal-limit-availability'
import {
  canRetryTerminalWarm,
  settleTerminalOutcomeKey,
  type TerminalOutcomeEntry
} from './terminal-outcome-tracking'
import {
  resetTerminalPaneAccountRegistryForTests,
  warmTerminalPaneAccounts
} from '../identity/terminal-pane-account-registry'

function harness(
  count: number,
  warm?: () => Promise<boolean>,
  now = () => NOW,
  provider: 'claude' | 'codex' = 'claude',
  usageService?: TerminalUsageLimitDeps['usageService']
) {
  let host = 'a'
  const panes = Array.from({ length: count }, (_, i): AutomaticSwitchTerminalPane => ({
    agent: provider,
    pty: makePty(`pty-${i}`),
    paneKey: `t:${i}`,
    session: { key: 'session_id', id: `s-${i}` }
  }))
  const rows = new Map<string, ReturnType<typeof makeRow>>()
  const cooldowns: Record<string, number> = {}
  const accounts = new Map<string, string>()
  const slowFirst = Promise.withResolvers<void>()
  const restarted: string[] = []
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (id) => {
      if (provider === 'claude' && count > 1 && id === 'pty-0') {
        await slowFirst.promise
      }
      restarted.push(id)
      const index = panes.findIndex((pane) => pane.pty.ptyId === id)
      const ptyId = `${id}-next`
      panes[index] = { ...panes[index], pty: makePty(ptyId) }
      return { ok: true, ptyId, followupAccepted: Promise.resolve(true) }
    }
  })
  const switchAccount = vi.fn<AutomaticSwitchAdapter['switch']>(async ({ cuts: [cut] }) => {
    cooldowns[host] = NOW + 3600_000
    host = host === 'a' ? 'b' : 'c'
    return { ...cut, movedTo: host }
  })
  const adapter: AutomaticSwitchAdapter = {
    provider,
    label: 'Claude',
    after: () => 0,
    idle: () => true,
    stateKey: () => 'k',
    switch: switchAccount,
    terminal: {
      agents: [provider],
      resumes: true,
      warm,
      limit: provider === 'codex' ? detectCodexTerminalUsageLimit : detectClaudeTerminalUsageLimit,
      panes: async () => panes,
      paneForKey: (key) => panes.find((pane) => pane.paneKey === key) ?? null,
      hostAccount: () => host,
      paneAccount: ({ pty }) => accounts.get(pty.ptyId) ?? 'a',
      noteRestarted: (id, account) => accounts.set(id, account!)
    }
  }
  const trigger = new TerminalUsageLimit({
    adapters: () => new Map([[provider, adapter]]),
    isSwitchingEnabled: () => true,
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: (key) => rows.get(key) ?? null,
    phaseOf: () => 'done',
    readCooldowns: () => cooldowns,
    attemptTimeoutMs: 50,
    usageService,
    now
  })
  const stop = (i: number, at = NOW - 1000, failed = true, restored = false, resetsAt?: number) => {
    const { paneKey } = panes[i]
    const row = makeRow({ agentType: provider, paneKey, stateStartedAt: at })
    const agent = failed ? row.mainAgent : undefined
    row.mainAgent = {
      ...agent,
      state: 'done',
      stateStartedAt: at,
      ...(failed &&
        provider === 'codex' && {
          outcome: 'failure',
          failure: { error: 'usage_limit_exceeded', resetsAt }
        })
    }
    rows.set(paneKey, row)
    if (restored) {
      trigger.reconcileHydratedPane(paneKey)
    } else {
      trigger.observe(movedToDone({ paneKey, transition: failed ? 'errored' : 'turn-finished' }))
    }
    return trigger.awaitLimitSwitch(paneKey, at)
  }
  const account = (i: number) => adapter.terminal!.paneAccount(panes[i])
  return {
    stop,
    slowFirst,
    restarted,
    switchAccount,
    cooldowns,
    account,
    adapter,
    trigger,
    select: (selected: string) => {
      host = selected
    }
  }
}

const continued = { outcome: 'moved', continued: true }
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetTerminalPaneAccountRegistryForTests()
})

it('moves ten limited panes independently, leaves healthy panes on A and handles subsequent limits', async () => {
  const h = harness(12)
  const first = Array.from({ length: 10 }, (_, i) => h.stop(i))
  expect(await Promise.all(first.slice(1))).toEqual(Array.from({ length: 9 }, () => continued))
  expect(h.restarted).toHaveLength(9)
  h.slowFirst.resolve()
  expect(await first[0]).toEqual(continued)
  expect(h.switchAccount).toHaveBeenCalledTimes(1)
  expect([h.account(10), h.stop(11, NOW, false), h.account(11)]).toEqual(['a', null, 'a'])
  expect([await h.stop(1, NOW - 500), h.account(1)]).toEqual([continued, 'c'])
  delete h.cooldowns.a
  expect([await h.stop(10, NOW - 200), h.account(10)]).toEqual([continued, 'c'])
  expect(h.switchAccount).toHaveBeenCalledTimes(2)
})

it.each(['restored', 'live', 'rejected', 'denied'])('%s warm-up after timeout', async (kind) => {
  vi.useFakeTimers({ now: NOW })
  const read = Promise.withResolvers<string>()
  const denied = kind === 'denied'
  const warm = vi.fn(async () => true).mockImplementationOnce(() => read.promise.then(() => true))
  const readFile = vi.spyOn(fs, 'readFile').mockReturnValue(read.promise)
  const h = harness(1, denied ? warmTerminalPaneAccounts : warm, Date.now)
  const result = h.stop(0, NOW - 1000, true, kind === 'restored')
  await vi.advanceTimersByTimeAsync(51)
  expect(await result).toEqual({ outcome: 'unmoved' })
  expect(h.switchAccount).not.toHaveBeenCalled()
  const failed = denied || kind === 'rejected'
  const finishRead = failed
    ? () => read.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
    : () => read.resolve('')
  finishRead()
  await vi.advanceTimersByTimeAsync(0)
  expect(readFile).toHaveBeenCalledTimes(denied ? 1 : 0)
  expect(h.restarted).toEqual(failed ? [] : ['pty-0'])
  expect(h.switchAccount).toHaveBeenCalledTimes(failed ? 0 : 1)
})

it('consumes an already-started rejection at the deadline', async () => {
  const rejected = Promise.reject(new Error('expired'))
  expect(await awaitWithinDeadline(rejected, 0, () => 0)).toEqual({ ok: false })
  await new Promise<void>((resolve) => setImmediate(resolve))
})

it('wakes waiting Codex panes on reset or selection and drops exited panes and timers', async () => {
  vi.useFakeTimers({ now: NOW })
  const h = harness(4, undefined, Date.now, 'codex')
  h.switchAccount.mockImplementation(async ({ cuts: [cut] }) => ({
    reasons: [{ cut, reason: 'all-cooling-down' }]
  }))
  h.cooldowns.a = NOW + 10_000
  h.cooldowns.b = NOW + 30_000
  const stop = (index: number, resetsAt: number) => h.stop(index, undefined, true, false, resetsAt)
  const initial = await Promise.all([
    stop(0, NOW + 10_000),
    stop(1, NOW + 30_000),
    stop(2, NOW + 30_000)
  ])
  expect(initial).toEqual(
    Array.from({ length: 3 }, () =>
      expect.objectContaining({ outcome: 'unmoved', reasonText: expect.any(String) })
    )
  )
  expect(vi.getTimerCount()).toBe(1)

  h.trigger.notePtyExited('pty-2')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(h.restarted).toEqual(['pty-0'])
  expect(h.account(0)).toBe('a')

  h.select('b')
  delete h.cooldowns.b
  h.trigger.notifyAvailabilityChanged(['codex'])
  await vi.advanceTimersByTimeAsync(0)
  expect(h.restarted).toEqual(['pty-0', 'pty-1'])
  expect(h.account(1)).toBe('b')

  h.select('a')
  await stop(3, NOW + 30_000)
  expect(vi.getTimerCount()).toBe(1)
  h.trigger.dispose()
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps 64 waiting panes outside the settled cache so a warming pane can retry', () => {
  const { adapter } = harness(0, undefined, undefined, 'codex')
  const byPane = new Map<string, TerminalOutcomeEntry>()
  const settled = new Set<string>()
  const queue = new TerminalWaitingQueue(
    byPane,
    {
      adapters: () => new Map([['codex', adapter]]),
      isSwitchingEnabled: () => true,
      phaseOf: () => 'done',
      readHookRow: () => null,
      readCooldowns: () => undefined,
      now: () => NOW
    },
    async () => {},
    settled
  )
  const row = makeRow()
  const promise = Promise.resolve({ outcome: 'unmoved' as const })
  const outcome = { stateStartedAt: row.stateStartedAt, turnEndedAt: row.stateStartedAt, promise }
  for (let i = 0; i < 64; i++) {
    const paneKey = `t:${i}`
    const entry = { ...outcome }
    byPane.set(paneKey, entry)
    settleTerminalOutcomeKey(byPane, settled, paneKey, promise)
    queue.retain(
      entry,
      adapter,
      { agent: 'codex', paneKey, pty: makePty(paneKey), session: null },
      makeRow({ paneKey }),
      {}
    )
    settleTerminalOutcomeKey(byPane, settled, paneKey, promise)
  }
  const warming: TerminalOutcomeEntry = {
    ...outcome,
    unhydrated: true,
    onward: {
      provider: 'codex',
      originalCut: { chain: 0, turnItemId: 'turn', turnEndedAt: NOW - 2000 },
      cutId: 'cut',
      ptyId: 'warming',
      incarnationId: null,
      accountId: 'b',
      sourceAccountId: 'a',
      signedOutAt: row.stateStartedAt
    }
  }
  byPane.set('warming', warming)
  settleTerminalOutcomeKey(byPane, settled, 'warming', promise)
  expect([...settled]).toEqual(['warming'])
  expect(byPane.size).toBe(65)
  expect(byPane.get('warming')?.onward).toEqual(warming.onward)
  expect(canRetryTerminalWarm(byPane.get('warming'), warming, row, 'done')).toBe(true)

  queue.clear('t:0')
  expect([...settled]).toEqual(['warming', 't:0'])
  queue.disposeAll()
  expect(settled.size).toBe(64)
  expect(byPane.size).toBe(64)
})

it('evicts failed hydration outcomes after 80 pane closes', async () => {
  const h = harness(80, async () => false, undefined, 'codex')
  h.adapter.terminal!.paneForKey = () => null
  for (let i = 0; i < 80; i++) {
    await h.stop(i)
    h.trigger.notePtyExited(`pty-${i}`)
  }
  const cached = Array.from({ length: 80 }, (_, i) =>
    h.trigger.awaitLimitSwitch(`t:${i}`, NOW - 1000)
  )
  expect(cached.slice(0, 16)).toEqual(Array(16).fill(null))
  expect(await Promise.all(cached.slice(16))).toEqual(
    Array.from({ length: 64 }, () => ({ outcome: 'unmoved' }))
  )
})

it('wakes a limited terminal when pausedAccounts changes', async () => {
  vi.useFakeTimers({ now: NOW })
  const h = harness(1, undefined, Date.now, 'codex')
  const settings = new Set<(updates: Record<string, unknown>) => void>()
  subscribeTerminalLimitAvailability(
    {
      onSettingsChanged: (listener) => {
        settings.add(listener)
        return () => settings.delete(listener)
      }
    },
    { onChanged: () => () => {} },
    h.trigger,
    { clearHolderSnapshots: () => {} },
    () => {}
  )
  h.select('b')
  h.adapter.targetHold = () => null
  await h.stop(0)
  expect(h.restarted).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
  h.adapter.targetHold = () => undefined
  for (const update of settings) {
    update({ pausedAccounts: [] })
  }
  await vi.advanceTimersByTimeAsync(0)
  expect(h.restarted).toEqual(['pty-0'])
  h.trigger.dispose()
})

it.each(['snapshot', 'delta'] as const)(
  'wakes on a usage %s while waiting and drops the listeners when empty or disposed',
  async (kind) => {
    vi.useFakeTimers({ now: NOW })
    type Usage = NonNullable<ReturnType<NonNullable<TerminalUsageLimitDeps['usageService']>>>
    let revision = 0
    const listen = <T>() => {
      const listeners = new Set<T>()
      return {
        listeners,
        subscribe: (fn: T) => {
          listeners.add(fn)
          return () => listeners.delete(fn)
        }
      }
    }
    const state = listen<Parameters<Usage['onStateChange']>[0]>()
    const delta = listen<Parameters<Usage['onUsageChange']>[0]>()
    const h = harness(2, undefined, Date.now, 'codex', () => ({
      cachedUsageRevision: () => revision,
      onStateChange: state.subscribe,
      onUsageChange: delta.subscribe
    }))
    expect(state.listeners.size + delta.listeners.size).toBe(0)
    h.select('b')
    h.adapter.targetHold = () => null
    await h.stop(0)
    expect(delta.listeners.size).toBe(1)
    h.adapter.targetHold = () => undefined
    revision++
    for (const notify of delta.listeners) {
      notify([{ provider: 'claude' }])
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(h.restarted).toEqual([])
    if (kind === 'snapshot') {
      for (const notify of state.listeners) {
        notify()
      }
    } else {
      for (const notify of delta.listeners) {
        notify([{ provider: 'codex' }])
      }
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(h.restarted).toEqual(['pty-0'])
    expect(state.listeners.size + delta.listeners.size).toBe(0)

    h.adapter.targetHold = () => null
    await h.stop(1)
    expect(state.listeners.size).toBe(1)
    h.trigger.dispose()
    expect(state.listeners.size + delta.listeners.size).toBe(0)
  }
)

it('retries once when availability changed during the switch that queued the stop', async () => {
  vi.useFakeTimers({ now: NOW })
  const h = harness(1, undefined, Date.now, 'codex')
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  h.switchAccount.mockImplementationOnce(async ({ cuts: [cut] }) => {
    started.resolve()
    await finish.promise
    return { reasons: [{ cut, reason: 'all-cooling-down' }] }
  })
  const stop = h.stop(0)
  await started.promise
  h.trigger.notifyAvailabilityChanged(['codex'])
  finish.resolve()
  await stop
  await vi.advanceTimersByTimeAsync(0)
  expect(h.restarted).toEqual(['pty-0'])
  expect(h.switchAccount).toHaveBeenCalledTimes(2)
})

it.each(['reported reset', 'cooldown', 'still blocked'] as const)(
  'retries once when a reset crosses the initial attempt boundary (%s)',
  async (kind) => {
    vi.useFakeTimers({ now: NOW })
    const warm = vi.fn(async () => true)
    const h = harness(1, warm, Date.now, 'codex')
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const resetsAt = NOW + 10
    h.switchAccount.mockImplementationOnce(async ({ cuts: [cut] }) => {
      started.resolve()
      await finish.promise
      return { reasons: [{ cut, reason: 'all-cooling-down' }] }
    })
    const cooldown = kind === 'cooldown'
    if (cooldown) {
      h.cooldowns.a = resetsAt
    }
    if (kind === 'still blocked') {
      h.adapter.targetHold = () => null
    }
    const stop = h.stop(
      0,
      NOW - DEFAULT_ACCOUNT_COOLDOWN_MS - 1000,
      true,
      false,
      cooldown ? undefined : resetsAt
    )
    await started.promise
    await vi.advanceTimersByTimeAsync(20)
    finish.resolve()
    await stop
    await vi.advanceTimersByTimeAsync(100)
    expect(warm).toHaveBeenCalledTimes(2)
    expect(h.restarted).toEqual(kind === 'still blocked' ? [] : ['pty-0'])
    expect(h.switchAccount).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    h.trigger.dispose()
  }
)

it.each(['ready', 'denied', 'exited'] as const)(
  'retries a timed-out waiting wake when hydration is %s',
  async (kind) => {
    vi.useFakeTimers({ now: NOW })
    const read = Promise.withResolvers<string>()
    const readFile = vi.spyOn(fs, 'readFile').mockReturnValue(read.promise)
    const warm = vi.fn(warmTerminalPaneAccounts).mockResolvedValueOnce(true)
    const h = harness(1, warm, Date.now, 'codex')
    h.switchAccount.mockImplementationOnce(async ({ cuts: [cut] }) => ({
      reasons: [{ cut, reason: 'all-cooling-down' }]
    }))
    await h.stop(0, undefined, true, false, NOW + 1000)
    await vi.advanceTimersByTimeAsync(1051)
    expect(h.restarted).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    if (kind === 'exited') {
      h.trigger.notePtyExited('pty-0')
    }
    if (kind === 'denied') {
      read.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
    } else {
      read.resolve('')
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(readFile).toHaveBeenCalledTimes(1)
    expect(h.restarted).toEqual(kind === 'ready' ? ['pty-0'] : [])
    expect(warm).toHaveBeenCalledTimes(kind === 'ready' ? 3 : 2)
  }
)
