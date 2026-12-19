import { describe, expect, it } from 'vitest'
import { budgetAlerts, parseTiers } from './usage-budget'
import type { RollupRow } from './usage-rollup'

const row = (key: string, costUsd: number, total: number): RollupRow => ({
  key,
  input: total,
  output: 0,
  cached: 0,
  total,
  costUsd,
  unpriced: 0
})

describe('budget alerts', () => {
  it('names the highest tier reached, only for today and real tickets', () => {
    const alerts = budgetAlerts(
      {
        byAccount: [],
        byDay: [row('2026-03-09', 99, 9), row('2026-03-10', 10, 10)],
        byTicket: [row('(no ticket)', 99, 9), row('ET-1', 2, 200), row('ET-2', 1.9, 1)]
      },
      {
        dayUsd: parseTiers('high=$10, notice=5, stop=20'),
        dayTokens: parseTiers(''),
        ticketUsd: parseTiers('2'),
        ticketTokens: parseTiers('notice=100; high=1,000')
      },
      '2026-03-10'
    )
    expect(
      alerts.map((a) => `${a.scope} ${a.key} ${a.metric} ${a.tier.name} ${a.tier.at}`)
    ).toEqual([
      'day 2026-03-10 usd high 10',
      'ticket ET-1 usd budget 2',
      'ticket ET-1 tokens notice 100'
    ])
  })
})
