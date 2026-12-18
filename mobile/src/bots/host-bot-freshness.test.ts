import { expect, it } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../src/shared/agent-status/contracts/agent-status-freshness'
import { earliestBotHomeAgentFreshness } from './host-bot-freshness'

const now = 1_000_000

it('rebuilds at the soonest fresh home agent, and ignores rows the clock cannot change', () => {
  const at = earliestBotHomeAgentFreshness(
    [
      {
        botHome: true,
        agents: [
          { state: 'working', updatedAt: now - 1_000 },
          { state: 'done', updatedAt: now - 5_000 },
          { state: 'working', updatedAt: now - AGENT_STATUS_STALE_AFTER_MS - 1 },
          { state: 'blocked', updatedAt: now, structuredHostOwned: true },
          { state: 'waiting', updatedAt: now, restoredUnconfirmed: true }
        ]
      },
      { agents: [{ state: 'working', updatedAt: now - 50_000 }] },
      { botHome: true, agents: [{ state: 'blocked', updatedAt: now - 500 }] }
    ],
    now
  )
  expect(at).toBe(now - 1_000 + AGENT_STATUS_STALE_AFTER_MS + 1)
})

it('wakes one millisecond after the last fresh instant', () => {
  const evidence = now - AGENT_STATUS_STALE_AFTER_MS
  expect(
    earliestBotHomeAgentFreshness(
      [{ botHome: true, agents: [{ state: 'working', updatedAt: evidence }] }],
      now
    )
  ).toBe(now + 1)
})
