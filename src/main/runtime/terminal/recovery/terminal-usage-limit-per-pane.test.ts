import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import { detectClaudeTerminalUsageLimit } from './terminal-usage-limit-detect'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

function harness(count = 1, warm?: () => Promise<void>, now = () => NOW) {
  let host = 'a'
  const panes = Array.from({ length: count }, (_, i): AutomaticSwitchTerminalPane => ({
    agent: 'claude',
    pty: makePty(`pty-${i}`),
    paneKey: `t:${i}`,
    session: { key: 'session_id', id: `s-${i}` }
  }))
  const rows = new Map<string, AgentStatusIpcPayload>()
  const cooldowns: Record<string, number> = {}
  const accounts = new Map(panes.map((pane) => [pane.pty.ptyId, 'a']))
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
      const pane = panes.find((candidate) => candidate.pty.ptyId === id)!
      pane.pty = makePty(`${id}-next`)
      return { ok: true, ptyId: pane.pty.ptyId, followupAccepted: Promise.resolve(true) }
    }
  })
  const switchAccount = vi.fn<AutomaticSwitchAdapter['switch']>(async ({ cuts }) => {
    cooldowns[host] = NOW + 3600_000
    host = host === 'a' ? 'b' : 'c'
    return { ...cuts[0], movedTo: host }
  })
  const adapter: AutomaticSwitchAdapter = {
    provider: 'claude',
    label: 'Claude',
    after: () => 0,
    idle: () => true,
    stateKey: () => 'k',
    switch: switchAccount,
    terminal: {
      agents: ['claude'],
      resumes: true,
      warm,
      limit: detectClaudeTerminalUsageLimit,
      panes: async () => panes,
      paneForKey: (key) => {
        const pane = panes.find((candidate) => candidate.paneKey === key)
        return pane ? { ...pane } : null
      },
      hostAccount: () => host,
      paneAccount: (pane) => accounts.get(pane.pty.ptyId),
      noteRestarted: (id, account) => accounts.set(id, account!)
    }
  }
  const trigger = new TerminalUsageLimit({
    adapters: () => new Map([['claude', adapter]]),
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
    const paneKey = panes[i].paneKey
    const row = makeRow({ paneKey, stateStartedAt: at })
    row.mainAgent = failed
      ? { ...row.mainAgent!, stateStartedAt: at }
      : { state: 'done', stateStartedAt: at }
    rows.set(paneKey, row)
    if (restored) {
      trigger.reconcileHydratedPane(paneKey)
    } else {
      trigger.observe(movedToDone({ paneKey, transition: failed ? 'errored' : 'turn-finished' }))
    }
    return trigger.awaitLimitSwitch(paneKey, at)
  }
  return {
    trigger,
    stop,
    slowFirst,
    restarted,
    switchAccount,
    expireA: () => delete cooldowns.a,
    account: (i: number) => accounts.get(panes[i].pty.ptyId)
  }
}

const continued = { outcome: 'moved', continued: true }
afterEach(() => void vi.useRealTimers())

it('moves ten limited panes independently, leaves healthy panes on A and handles subsequent limits', async () => {
  const h = harness(12)
  const first = Array.from({ length: 10 }, (_, i) => h.stop(i))
  expect(await Promise.all(first.slice(1))).toEqual(Array.from({ length: 9 }, () => continued))
  expect(h.restarted).toHaveLength(9)
  h.slowFirst.resolve()
  expect(await first[0]).toEqual(continued)
  expect(h.switchAccount).toHaveBeenCalledTimes(1)
  expect(h.account(10)).toBe('a')
  expect(h.stop(11, NOW, false)).toBeNull()
  expect(h.account(11)).toBe('a')
  expect(await h.stop(1, NOW - 500)).toEqual(continued)
  expect(h.account(1)).toBe('c')
  h.expireA()
  expect(await h.stop(10, NOW - 200)).toEqual(continued)
  expect(h.account(10)).toBe('c')
  expect(h.switchAccount).toHaveBeenCalledTimes(2)
})

it.each(['restored', 'live', 'rejected'] as const)(
  'handles %s registry warm-up after the deadline',
  async (kind) => {
    vi.useFakeTimers({ now: NOW })
    const ready = Promise.withResolvers<void>()
    const warm = vi.fn(() => Promise.resolve()).mockReturnValueOnce(ready.promise)
    const h = harness(1, warm, Date.now)
    const result = h.stop(0, NOW - 1000, true, kind === 'restored')
    await vi.advanceTimersByTimeAsync(51)
    expect(await result).toEqual({ outcome: 'unmoved' })
    expect(h.switchAccount).not.toHaveBeenCalled()
    if (kind === 'rejected') {
      ready.reject(new Error('read failed'))
    } else {
      ready.resolve()
    }
    await vi.advanceTimersByTimeAsync(0)
    await h.trigger.awaitLimitSwitch('t:0', NOW - 1000)
    expect(h.restarted).toEqual(kind === 'rejected' ? [] : ['pty-0'])
    expect(h.switchAccount).toHaveBeenCalledTimes(kind === 'rejected' ? 0 : 1)
  }
)

it('consumes an already-started rejection at the deadline', async () => {
  expect(await awaitWithinDeadline(Promise.reject(new Error('expired')), 0, () => 0)).toEqual({
    ok: false
  })
  // Vitest fails the suite if the rejection escapes on the next turn.
  await new Promise<void>((resolve) => setImmediate(resolve))
})
