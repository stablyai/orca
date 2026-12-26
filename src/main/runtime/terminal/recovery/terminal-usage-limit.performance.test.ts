import { expect, it, vi } from 'vitest'
import { managedSwitchHistory } from '../../../providers/accounts/account-refusals'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { TerminalUsageLimit } from './terminal-usage-limit'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'

// PR #84263: nested refusal histories used to rebuild both sets for every waiter in every round.
it('checks at most one refusal list per waiter and failed switch', async () => {
  const keys = Array.from({ length: 300 }, (_, i) => `tab-${i}:leaf-${i}`)
  const resetsAt = NOW + 3600_000
  const refused = Array.from({ length: 9 }, (_, i) => ({
    id: String(i + 1),
    turnEndedAt: NOW - 5000,
    resetsAt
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
      limit: (row) => ({ resetsAt, refused: refused.slice(keys.indexOf(row.paneKey)) }),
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
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async () => {
      throw new Error('unexpected restart')
    }
  })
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
  expect(rounds).toBe(10)
  expect(standing.mock.calls.length).toBeLessThanOrEqual(309)
})
