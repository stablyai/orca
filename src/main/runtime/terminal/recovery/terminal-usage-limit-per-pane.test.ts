import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { detectClaudeTerminalUsageLimit } from './terminal-usage-limit-detect'
import { makePty, makeRow, movedToDone, NOW, PANE_KEY } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

const flush = async () => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
  }
}

describe('TerminalUsageLimit per-pane isolation', () => {
  it('proves ten A failures give one A->B and ten independent continuations, healthy A stays, B->C, and late A->C without A cooldown', async () => {
    let host: string | null = 'a@example.test'
    let cooldowns: Record<string, number> | undefined
    let scans = 0
    const slowFirst = Promise.withResolvers<void>()
    const panes = Array.from({ length: 12 }, (_, i) => ({
      agent: 'claude' as const,
      pty: makePty(`pty-${i}`),
      paneKey: `t:${i}`,
      session: { key: 'session_id' as const, id: `s-${i}` }
    }))
    const accountByPty = new Map<string, string | null | undefined>(
      panes.map((p) => [p.pty.ptyId, 'a@example.test'])
    )
    const phases = new Map<string, 'done' | 'working' | 'rest'>(
      panes.map((p, i) => [p.paneKey, i === 11 ? 'working' : 'done'])
    )
    const rows = new Map<string, AgentStatusIpcPayload>()
    const restarted: string[] = []
    const mover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: (k) => phases.get(k) ?? 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId) => {
        if (ptyId === 'pty-0') {
          await slowFirst.promise
        }
        restarted.push(ptyId)
        const next = `${ptyId}-next`
        const idx = panes.findIndex((p) => p.pty.ptyId === ptyId)
        if (idx !== -1) {
          panes[idx] = { ...panes[idx]!, pty: makePty(next) }
        }
        return { ok: true, ptyId: next, followupAccepted: Promise.resolve(true) }
      }
    })
    const terminal: NonNullable<AutomaticSwitchAdapter['terminal']> = {
      agents: ['claude'],
      resumes: true,
      limit: (r) =>
        r.mainAgent?.failure?.error === 'rate_limit' ? { resetsAt: NOW + 3600_000 } : null,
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
    const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
      await Promise.resolve()
      if (host === 'a@example.test') {
        host = 'b@example.test'
        cooldowns = { 'a@example.test': NOW + 3600_000 }
        return { ...req.cuts[0], movedTo: 'b@example.test' }
      }
      if (host === 'b@example.test') {
        host = 'c@example.test'
        cooldowns = { ...cooldowns, 'b@example.test': NOW + 3600_000 }
        return { ...req.cuts[0], movedTo: 'c@example.test' }
      }
      return undefined
    })
    const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
      [
        'claude',
        {
          provider: 'claude',
          label: 'Claude',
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
      now: () => NOW
    })

    for (let i = 0; i < 10; i += 1) {
      rows.set(`t:${i}`, makeRow({ paneKey: `t:${i}` }))
      trigger.observe(movedToDone({ paneKey: `t:${i}` }))
    }
    const outcomes1to9 = await Promise.all(
      Array.from({ length: 9 }, (_, i) => trigger.awaitLimitSwitch(`t:${i + 1}`, NOW - 1000))
    )
    expect(outcomes1to9).toEqual(
      Array.from({ length: 9 }, () => ({ outcome: 'moved', continued: true }))
    )
    expect(restarted).toHaveLength(9)
    slowFirst.resolve()
    expect(await trigger.awaitLimitSwitch('t:0', NOW - 1000)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(switchSpy).toHaveBeenCalledTimes(1)
    expect(host).toBe('b@example.test')
    expect(restarted).toHaveLength(10)
    expect(scans).toBe(1)

    // Healthy idle pane 10 and working pane 11 (finishing normally) stay on A with zero switches/scans.
    rows.set(
      't:11',
      makeRow({ paneKey: 't:11', mainAgent: { state: 'done', stateStartedAt: NOW } })
    )
    phases.set('t:11', 'done')
    trigger.observe(movedToDone({ paneKey: 't:11', transition: 'turn-finished' }))
    await flush()
    expect(accountByPty.get(panes[10]!.pty.ptyId)).toBe('a@example.test')
    expect(accountByPty.get(panes[11]!.pty.ptyId)).toBe('a@example.test')
    expect(restarted).toHaveLength(10)
    expect(scans).toBe(1)

    // Later, a B pane fails -> single B -> C switch.
    rows.set(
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
    trigger.observe(movedToDone({ paneKey: 't:1' }))
    expect(await trigger.awaitLimitSwitch('t:1', NOW - 500)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(switchSpy).toHaveBeenCalledTimes(2)
    expect(host).toBe('c@example.test')

    // Late A failure after A's cooldown expired moves directly A -> C without advancing C.
    cooldowns = { 'b@example.test': NOW + 3600_000 }
    rows.set(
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
    trigger.observe(movedToDone({ paneKey: 't:10' }))
    expect(await trigger.awaitLimitSwitch('t:10', NOW - 200)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(switchSpy).toHaveBeenCalledTimes(2)
    expect(accountByPty.get(panes[10]!.pty.ptyId)).toBe('c@example.test')
  })
})

it('retries a restored limit after cold pane account hydration times out', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(NOW)
    const ready = Promise.withResolvers<void>()
    const row = makeRow()
    const pane = { agent: 'claude' as const, paneKey: PANE_KEY, pty: makePty(), session: null }
    const switchAccount = vi.fn(async () => ({ reasons: [] }))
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
        limit: detectClaudeTerminalUsageLimit,
        warm: () => ready.promise,
        panes: async () => [pane],
        paneForKey: () => pane,
        paneAccount: () => 'acc-a',
        hostAccount: () => 'acc-a'
      }
    }
    const trigger = new TerminalUsageLimit({
      adapters: () => new Map([['claude', adapter]]),
      isSwitchingEnabled: () => true,
      paneMover: () => {
        throw new Error('No destination was selected')
      },
      hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
      readHookRow: () => row,
      phaseOf: () => 'done',
      readCooldowns: () => undefined,
      attemptTimeoutMs: 50,
      now: Date.now
    })

    trigger.reconcileHydratedPane(PANE_KEY)
    await vi.advanceTimersByTimeAsync(51)
    expect(await trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)).toEqual({
      outcome: 'unmoved'
    })
    expect(switchAccount).not.toHaveBeenCalled()

    ready.resolve()
    trigger.reconcileHydratedPane(PANE_KEY)
    await trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
    expect(switchAccount).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})
