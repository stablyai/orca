import { expect, it, vi } from 'vitest'
import { managedSwitchHistory } from '../../../providers/accounts/account-refusals'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { paneRestartMover } from './terminal-usage-limit-restart-cases.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'

// PR #84263: each waiter used to rebuild the failed switch’s exclusion set.
it('checks the failed switch’s refusal list once for 300 terminals', async () => {
  const keys = Array.from({ length: 300 }, (_, i) => `tab-${i}:leaf-${i}`)
  const resetsAt = NOW + 3600_000
  const refused = [{ id: '1', turnEndedAt: NOW - 5000, resetsAt }]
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
      limit: (row) => ({ resetsAt, refused: row.paneKey === keys[0] ? refused : undefined }),
      panes: async () => [],
      paneForKey: (paneKey) => ({ agent: 'claude', paneKey, pty: makePty(paneKey), session: null }),
      paneAccount: () => '0',
      hostAccount: () => '0',
      paneStillMoves: () => true
    },
    switch: async ({ cuts }) => {
      rounds++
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
    now: () => NOW
  })
  for (const paneKey of keys) {
    limits.observe(movedToDone({ paneKey }))
  }
  await Promise.all(keys.map((key) => limits.awaitLimitSwitch(key, NOW - 1000)))
  expect(rounds).toBe(2)
  expect(standing.mock.calls.filter(([list]) => list === refused)).toHaveLength(1)
})
