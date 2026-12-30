import { expect, it, vi } from 'vitest'
import { managedSwitchHistory } from '../../../providers/accounts/account-refusals'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { paneRestartMover } from './terminal-usage-limit-restart-cases.test-fixture'
import { offHostLimitRecorder, type CooldownStore } from './terminal-usage-limit-cooldown'
import { TerminalUsageLimit } from './terminal-usage-limit'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'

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

// #87580: ignore live output and check only the reporting provider at each disabled limit.
it.each([10, 100])('checks one provider per limit across %i panes', (count) => {
  const checked: string[] = []
  const limits = new TerminalUsageLimit({
    isSwitchingEnabled: (agent) => {
      checked.push(agent)
      return false
    },
    adapters: () => new Map(),
    paneMover: () => paneRestartMover(() => false, [], new Map()),
    hostLaunchHome: async () => null,
    readHookRow: (paneKey) => makeRow({ paneKey }),
    phaseOf: () => 'done',
    readCooldowns: () => undefined,
    now: () => NOW
  })
  for (let i = 0; i < count; i++) {
    const change = movedToDone({ paneKey: `tab-${i}:leaf-${i}` })
    limits.observe({ ...change, kind: 'observed', phase: 'working' })
    limits.observe(change)
  }
  expect(checked).toEqual(Array(count).fill('claude'))
})
