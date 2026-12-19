import { describe, expect, it } from 'vitest'
import { budgetAlerts } from './usage-budget'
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
  it('flags only today and real tickets that reach an enabled limit', () => {
    const alerts = budgetAlerts(
      {
        byAccount: [],
        byDay: [row('2026-03-09', 99, 9), row('2026-03-10', 5, 10)],
        byTicket: [row('(no ticket)', 99, 9), row('ET-1', 2, 200), row('ET-2', 1.9, 1)]
      },
      { dayUsd: 5, dayTokens: 0, ticketUsd: 2, ticketTokens: 100 },
      '2026-03-10'
    )
    expect(alerts.map((a) => `${a.scope} ${a.key} ${a.metric} ${a.value}`)).toEqual([
      'day 2026-03-10 usd 5',
      'ticket ET-1 usd 2',
      'ticket ET-1 tokens 200'
    ])
  })
})
