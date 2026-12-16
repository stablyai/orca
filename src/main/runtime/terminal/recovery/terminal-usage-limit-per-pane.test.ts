import * as fs from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  detectClaudeTerminalUsageLimit,
  detectCodexTerminalUsageLimit
} from './terminal-usage-limit-detect'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'
import {
  resetTerminalPaneAccountRegistryForTests,
  warmTerminalPaneAccounts
} from '../identity/terminal-pane-account-registry'

function harness(
  count: number,
  warm?: () => Promise<boolean>,
  now = () => NOW,
  provider: 'claude' | 'codex' = 'claude'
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
    now
  })
  const stop = (i: number, at = NOW - 1000, failed = true, restored = false) => {
    const { paneKey } = panes[i]
    const row = makeRow({ paneKey, stateStartedAt: at })
    const agent = failed ? row.mainAgent : undefined
    row.mainAgent = { ...agent, state: 'done', stateStartedAt: at }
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
    panes,
    rows,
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
  const stop = (index: number, resetsAt: number) => {
    const { paneKey } = h.panes[index]
    h.rows.set(
      paneKey,
      makeRow({
        agentType: 'codex',
        paneKey,
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          stateStartedAt: NOW - 1000,
          failure: { error: 'usage_limit_exceeded', resetsAt }
        }
      })
    )
    h.trigger.observe(movedToDone({ paneKey }))
    return h.trigger.awaitLimitSwitch(paneKey, NOW - 1000)
  }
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
