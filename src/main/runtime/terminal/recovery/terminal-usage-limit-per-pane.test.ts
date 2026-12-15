import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

const flush = async () => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
  }
}

function makeFleet(opts: {
  provider: 'claude' | 'codex'
  count: number
  switchImpl: (
    cuts: readonly AutomaticAccountSwitchCut[]
  ) => Promise<AutomaticAccountSwitchResult | undefined>
  onRestart?: (ptyId: string) => Promise<void>
  now?: () => number
  setTimer?: (run: () => void, delayMs: number) => { cancel: () => void }
}) {
  let host: string | null = 'a@example.test'
  let cooldowns: Record<string, number> | undefined
  let scans = 0
  const panes = Array.from({ length: opts.count }, (_, i) => ({
    agent: opts.provider,
    pty: makePty(`pty-${i}`),
    paneKey: `t:${i}`,
    session: { key: 'session_id' as const, id: `s-${i}` }
  }))
  const accountByPty = new Map<string, string | null | undefined>(
    panes.map((p) => [p.pty.ptyId, 'a@example.test'])
  )
  const phases = new Map<string, 'done' | 'working' | 'rest'>(panes.map((p) => [p.paneKey, 'done']))
  const rows = new Map<string, AgentStatusIpcPayload>()
  const restarted: { ptyId: string; target: string | null }[] = []
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: (k) => phases.get(k) ?? 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId) => {
      await opts.onRestart?.(ptyId)
      restarted.push({ ptyId, target: host })
      const next = `${ptyId}-next`
      const idx = panes.findIndex((p) => p.pty.ptyId === ptyId)
      if (idx !== -1) {
        panes[idx] = { ...panes[idx]!, pty: makePty(next) }
      }
      return { ok: true, ptyId: next, followupAccepted: Promise.resolve(true) }
    }
  })
  const terminal: NonNullable<AutomaticSwitchAdapter['terminal']> = {
    agents: [opts.provider],
    resumes: true,
    limit: (r) =>
      r.mainAgent?.failure?.error === 'rate_limit' ||
      r.mainAgent?.failure?.error === 'usage_limit_exceeded'
        ? { resetsAt: r.mainAgent.failure.resetsAt ?? NOW + 3600_000 }
        : null,
    ptyIds: () => panes.map((p) => p.pty.ptyId),
    sessionRowPaneKeys: () => [],
    panes: async () => {
      scans += 1
      return panes
    },
    paneForKey: (k) => panes.find((p) => p.paneKey === k) ?? null,
    paneAccount: (p) => accountByPty.get(p.pty.ptyId),
    hostAccount: () => host,
    paneStillMoves: () => true,
    noteRestarted: (ptyId, next) => accountByPty.set(ptyId, next)
  }
  const switchSpy = vi.fn((req: { cuts: readonly AutomaticAccountSwitchCut[] }) =>
    opts.switchImpl(req.cuts)
  )
  const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
    [
      opts.provider,
      {
        provider: opts.provider,
        label: opts.provider,
        after: () => 0,
        idle: () => true,
        stateKey: () => 'k',
        terminal,
        switch: switchSpy
      }
    ]
  ])
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => adapters,
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: (k) => rows.get(k) ?? null,
    phaseOf: (k) => phases.get(k) ?? 'done',
    readCooldowns: () => cooldowns,
    setTimer: opts.setTimer,
    now: opts.now ?? (() => NOW)
  })
  return {
    panes,
    accountByPty,
    phases,
    rows,
    restarted,
    switchSpy,
    trigger,
    scans: () => scans,
    host: () => host,
    setHost: (v: string | null) => {
      host = v
    },
    setCooldowns: (v: Record<string, number> | undefined) => {
      cooldowns = v
    }
  }
}

describe('TerminalUsageLimit per-pane isolation and waiting', () => {
  it('proves ten A failures give one A->B and ten independent continuations, healthy A stays, B->C, and late A->C without A cooldown', async () => {
    const slowFirst = Promise.withResolvers<void>()
    const f = makeFleet({
      provider: 'claude',
      count: 12,
      onRestart: (id) => (id === 'pty-0' ? slowFirst.promise : Promise.resolve()),
      switchImpl: async (cuts) => {
        await Promise.resolve()
        if (f.host() === 'a@example.test') {
          f.setHost('b@example.test')
          f.setCooldowns({ 'a@example.test': NOW + 3600_000 })
          return { ...cuts[0], movedTo: 'b@example.test' }
        }
        if (f.host() === 'b@example.test') {
          f.setHost('c@example.test')
          f.setCooldowns({ 'a@example.test': NOW + 3600_000, 'b@example.test': NOW + 3600_000 })
          return { ...cuts[0], movedTo: 'c@example.test' }
        }
        return undefined
      }
    })
    f.phases.set('t:11', 'working')
    for (let i = 0; i < 10; i += 1) {
      f.rows.set(`t:${i}`, makeRow({ paneKey: `t:${i}` }))
      f.trigger.observe(movedToDone({ paneKey: `t:${i}` }))
    }
    const outcomes1to9 = await Promise.all(
      Array.from({ length: 9 }, (_, i) => f.trigger.awaitLimitSwitch(`t:${i + 1}`, NOW - 1000))
    )
    expect(outcomes1to9).toEqual(
      Array.from({ length: 9 }, () => ({ outcome: 'moved', continued: true }))
    )
    expect(f.restarted).toHaveLength(9)
    slowFirst.resolve()
    expect(await f.trigger.awaitLimitSwitch('t:0', NOW - 1000)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(f.switchSpy).toHaveBeenCalledTimes(1)
    expect(f.host()).toBe('b@example.test')
    expect(f.restarted).toHaveLength(10)
    expect(f.scans()).toBe(1)

    // Healthy idle pane 10 and working pane 11 (finishing normally) stay on A with zero switches/scans.
    f.rows.set(
      't:11',
      makeRow({ paneKey: 't:11', mainAgent: { state: 'done', stateStartedAt: NOW } })
    )
    f.phases.set('t:11', 'done')
    f.trigger.observe(movedToDone({ paneKey: 't:11', transition: 'turn-finished' }))
    await flush()
    expect(f.accountByPty.get(f.panes[10]!.pty.ptyId)).toBe('a@example.test')
    expect(f.accountByPty.get(f.panes[11]!.pty.ptyId)).toBe('a@example.test')
    expect(f.restarted).toHaveLength(10)
    expect(f.scans()).toBe(1)

    // Later, a B pane fails -> single B -> C switch.
    f.rows.set(
      't:1',
      makeRow({
        paneKey: 't:1',
        stateStartedAt: NOW - 500,
        mainAgent: {
          state: 'done',
          stateStartedAt: NOW - 500,
          failure: { error: 'rate_limit', message: "You've hit your limit · resets 8pm (UTC)" }
        }
      })
    )
    f.trigger.observe(movedToDone({ paneKey: 't:1' }))
    expect(await f.trigger.awaitLimitSwitch('t:1', NOW - 500)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(f.switchSpy).toHaveBeenCalledTimes(2)
    expect(f.host()).toBe('c@example.test')

    // Late A failure after A's cooldown expired moves directly A -> C without advancing C.
    f.setCooldowns({ 'b@example.test': NOW + 3600_000 })
    f.rows.set(
      't:10',
      makeRow({
        paneKey: 't:10',
        stateStartedAt: NOW - 200,
        mainAgent: {
          state: 'done',
          stateStartedAt: NOW - 200,
          failure: { error: 'rate_limit', message: "You've hit your limit · resets 8pm (UTC)" }
        }
      })
    )
    f.trigger.observe(movedToDone({ paneKey: 't:10' }))
    expect(await f.trigger.awaitLimitSwitch('t:10', NOW - 200)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(f.switchSpy).toHaveBeenCalledTimes(2)
    expect(f.accountByPty.get(f.panes[10]!.pty.ptyId)).toBe('c@example.test')
  })

  it('retains waiting terminals with one earliest-reset timer, wakes on availability or recovered current, and clears on exit/dispose', async () => {
    let now = NOW
    const timers: { run: () => void; delayMs: number; cancelled: boolean; fired: boolean }[] = []
    const f = makeFleet({
      provider: 'codex',
      count: 3,
      now: () => now,
      setTimer: (run, delayMs) => {
        const entry = {
          run: () => {
            entry.fired = true
            run()
          },
          delayMs,
          cancelled: false,
          fired: false
        }
        timers.push(entry)
        return {
          cancel: () => {
            entry.cancelled = true
          }
        }
      },
      switchImpl: async (cuts) => ({ reasons: [{ cut: cuts[0], reason: 'all-cooling-down' }] })
    })
    f.setCooldowns({ 'a@example.test': NOW + 10_000, 'b@example.test': NOW + 30_000 })
    for (let i = 0; i < 3; i += 1) {
      f.rows.set(
        `t:${i}`,
        makeRow({
          agentType: 'codex',
          paneKey: `t:${i}`,
          stateStartedAt: NOW - 1000,
          mainAgent: {
            state: 'done',
            outcome: 'failure',
            stateStartedAt: NOW - 1000,
            failure: { error: 'usage_limit_exceeded', resetsAt: NOW + (i === 0 ? 10_000 : 30_000) }
          }
        })
      )
      f.trigger.observe(movedToDone({ paneKey: `t:${i}` }))
    }
    const initial = await Promise.all(
      f.panes.map((p) => f.trigger.awaitLimitSwitch(p.paneKey, NOW - 1000))
    )
    expect(initial.every((o) => o?.outcome === 'unmoved' && 'reasonText' in o)).toBe(true)
    const activeTimers = () => timers.filter((t) => !t.cancelled && !t.fired)
    expect(activeTimers()).toHaveLength(1)
    expect(activeTimers()[0]?.delayMs).toBe(10_000)

    f.trigger.notePtyExited(f.panes[2]!.pty.ptyId)
    now = NOW + 10_000
    activeTimers()[0]!.run()
    await vi.waitFor(() => {
      expect(f.restarted).toEqual([{ ptyId: 'pty-0', target: 'a@example.test' }])
    })

    f.setHost('b@example.test')
    f.setCooldowns({})
    f.trigger.notifyAvailabilityChanged(['codex'])
    await vi.waitFor(() => {
      expect(f.restarted).toEqual([
        { ptyId: 'pty-0', target: 'a@example.test' },
        { ptyId: 'pty-1', target: 'b@example.test' }
      ])
    })
    f.trigger.dispose()
    expect(activeTimers()).toHaveLength(0)
  })
})
