import * as fs from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import { bindTerminalLimitAvailability } from './terminal-limit-availability'
import {
  detectClaudeTerminalUsageLimit,
  detectCodexTerminalUsageLimit
} from './terminal-usage-limit-detect'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { TerminalUsageLimit } from './terminal-usage-limit'
import {
  resetTerminalPaneAccountRegistryForTests,
  warmTerminalPaneAccounts
} from '../identity/terminal-pane-account-registry'

function harness(count: number, warm?: () => Promise<boolean>, now = () => NOW, codex = false) {
  const provider = codex ? 'codex' : 'claude'
  const cooldowns: Record<string, number> = {}
  let settings = createGlobalSettingsFixture({
    automaticAccountSwitching: true,
    activeCodexManagedAccountId: 'a',
    accountCooldowns: { [provider]: cooldowns }
  })
  let listener: Parameters<NonNullable<RuntimeStore['onSettingsChanged']>>[0] | undefined
  let host = 'a'
  let floor = 0
  const update = (patch: Parameters<NonNullable<typeof listener>>[0]) => {
    settings = { ...settings, ...patch }
    host = settings.activeCodexManagedAccountId ?? host
    listener?.(patch, settings)
  }
  const panes = Array.from({ length: count }, (_, i): AutomaticSwitchTerminalPane => ({
    agent: provider,
    pty: makePty(`pty-${i}`),
    paneKey: `t:${i}`,
    session: { key: 'session_id', id: `s-${i}` }
  }))
  const rows = new Map<string, ReturnType<typeof makeRow>>()
  const accounts = new Map<string, string>()
  const slowFirst = Promise.withResolvers<void>()
  const restarted: string[] = []
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (id) => {
      if (count > 1 && id === 'pty-0') {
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
    after: () => floor,
    idle: () => true,
    stateKey: () => 'k',
    switch: switchAccount,
    terminal: {
      agents: [provider],
      get resumes() {
        return !codex || settings.codexShareHistoryAcrossAccounts !== false
      },
      warm,
      limit: codex ? detectCodexTerminalUsageLimit : detectClaudeTerminalUsageLimit,
      panes: async () => panes,
      paneForKey: (key) => panes.find((pane) => pane.paneKey === key) ?? null,
      hostAccount: () => host,
      paneAccount: ({ pty }) => accounts.get(pty.ptyId) ?? 'a',
      noteRestarted: (id, account) => accounts.set(id, account!)
    }
  }
  const trigger = new TerminalUsageLimit({
    adapters: () => new Map([[provider, adapter]]),
    isSwitchingEnabled: () => settings.automaticAccountSwitching === true,
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: (key) => rows.get(key) ?? null,
    phaseOf: () => 'done',
    readCooldowns: () => cooldowns,
    attemptTimeoutMs: 50,
    now
  })
  bindTerminalLimitAvailability(
    {
      getSettings: () => settings,
      onSettingsChanged: (fn) => {
        listener = fn
        return () => {
          listener = undefined
        }
      }
    },
    trigger,
    mover,
    () => {}
  )
  const stop = (i: number, at = NOW - 1000, failed = true, restored = false, reset?: number) => {
    const { paneKey } = panes[i]
    const row = makeRow({ paneKey, agentType: provider, stateStartedAt: at })
    const agent = failed ? row.mainAgent : undefined
    row.mainAgent = { ...agent, state: 'done', stateStartedAt: at }
    if (codex && failed) {
      row.mainAgent.failure = { error: 'usage_limit_exceeded', resetsAt: reset }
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
    rows,
    slowFirst,
    restarted,
    switchAccount,
    cooldowns,
    account,
    trigger,
    adapter,
    update,
    setFloor: (at: number) => {
      floor = at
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

it.each(['restored', 'live', 'rejected', 'denied', 'false'])(
  '%s warm-up after timeout',
  async (kind) => {
    vi.useFakeTimers({ now: NOW })
    const read = Promise.withResolvers<string>()
    const denied = kind === 'denied'
    const warm = vi
      .fn(async () => true)
      .mockImplementationOnce(() => read.promise.then(() => kind !== 'false'))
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
    expect(h.restarted).toEqual(failed || kind === 'false' ? [] : ['pty-0'])
    expect(h.switchAccount).toHaveBeenCalledTimes(failed || kind === 'false' ? 0 : 1)
  }
)

it('consumes an already-started rejection at the deadline', async () => {
  const rejected = Promise.reject(new Error('expired'))
  expect(await awaitWithinDeadline(rejected, 0, () => 0)).toEqual({ ok: false })
  await new Promise<void>((resolve) => setImmediate(resolve))
})

const blocked: AutomaticSwitchAdapter['switch'] = async ({ cuts: [cut] }) => ({
  reasons: [{ cut, reason: 'all-cooling-down' }]
})

it('resumes an observed same turn through reset while dropping changed or retired stops', async () => {
  vi.useFakeTimers({ now: NOW })
  const h = harness(4, undefined, Date.now, true)
  h.switchAccount.mockImplementation(blocked)
  const reset = NOW + 1000
  h.cooldowns.a = reset
  for (let i = 0; i < 4; i++) {
    expect(await h.stop(i, undefined, true, false, reset)).toMatchObject({
      outcome: 'unmoved',
      reasonText: expect.any(String)
    })
  }
  for (const paneKey of ['t:0', 't:2', 't:3']) {
    const row = h.rows.get(paneKey)!
    const stateStartedAt = row.stateStartedAt + 1
    h.rows.set(paneKey, {
      ...row,
      stateStartedAt,
      ...(paneKey === 't:2' && { providerSession: { key: 'session_id', id: 'changed' } }),
      ...(paneKey === 't:3' && { mainAgent: { ...row.mainAgent!, stateStartedAt } })
    })
    h.trigger.observe({ kind: 'observed', paneKey, phase: 'done', at: NOW + 1, workspace: null })
    if (paneKey !== 't:0') {
      expect(await h.trigger.awaitLimitSwitch(paneKey, row.stateStartedAt)).toEqual({
        outcome: 'superseded'
      })
    }
  }
  h.trigger.notePtyExited('pty-1')
  h.slowFirst.resolve()
  await vi.advanceTimersByTimeAsync(999)
  expect(h.restarted).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(h.restarted).toEqual(['pty-0'])
  expect(h.account(0)).toBe('a')
  h.trigger.dispose()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['disable', 'history', 'floor', 'dispose'])(
  'invalidates an in-flight original stop on %s',
  async (kind) => {
    const hold = Promise.withResolvers<boolean>()
    const h = harness(1, () => hold.promise, undefined, true)
    const result = h.stop(0)
    if (kind === 'disable') {
      h.update({ automaticAccountSwitching: false })
      h.update({ automaticAccountSwitching: true })
    } else if (kind === 'history') {
      h.update({ codexShareHistoryAcrossAccounts: false })
      h.update({ codexShareHistoryAcrossAccounts: true })
    } else if (kind === 'floor') {
      h.setFloor(NOW)
      h.update({ automaticAccountSwitchFloors: { codex: NOW } })
    } else {
      h.trigger.dispose()
    }
    hold.resolve(true)
    expect(await result).toEqual({ outcome: 'unmoved' })
    expect(h.restarted).toEqual([])
  }
)

it('retains a transition through equivalent initial and final availability', async () => {
  vi.useFakeTimers({ now: NOW })
  const h = harness(1, undefined, Date.now, true)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  h.switchAccount.mockImplementationOnce(async (request) => {
    started.resolve()
    await release.promise
    return blocked(request)
  })
  const result = h.stop(0)
  await started.promise
  h.update({ accountCooldowns: { codex: { a: NOW + 500 } } })
  h.update({ accountCooldowns: {} })
  release.resolve()
  expect(await result).toEqual(expect.objectContaining({ outcome: 'unmoved' }))
  await vi.advanceTimersByTimeAsync(0)
  expect(h.restarted).toEqual(['pty-0'])
  h.trigger.dispose()
})

it('bounds settled unhydrated outcomes independently of the live waiting panes', async () => {
  const h = harness(145, undefined, undefined, true)
  h.switchAccount.mockImplementation(blocked)
  await Promise.all(Array.from({ length: 64 }, (_, i) => h.stop(i)))
  h.adapter.terminal!.paneForKey = () => null
  for (let i = 64; i < 144; i++) {
    await h.stop(i)
    h.trigger.notePtyExited(`pty-${i}`)
  }
  const cached = Array.from({ length: 144 }, (_, i) =>
    h.trigger.awaitLimitSwitch(`t:${i}`, NOW - 1000)
  )
  expect(cached.slice(64, 80)).toEqual(Array(16).fill(null))
  expect(cached.filter(Boolean)).toHaveLength(128)
  h.trigger.dispose()
})
