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
