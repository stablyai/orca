import { describe, expect, it } from 'vitest'
import { rollUp, usageCsv, type UsageEntry } from './usage-rollup'

const entry = (over: Partial<UsageEntry>): UsageEntry => ({
  timestamp: '2026-03-10T12:00:00',
  account: 'a',
  model: 'm',
  cwd: null,
  gitBranch: null,
  input: 100,
  output: 10,
  cached: 1000,
  costUsd: 0.5,
  ...over
})

describe('usage rollup', () => {
  it('attributes whole ticket ids, never counts reported totals twice, and escapes CSV', () => {
    const rollup = rollUp(
      [
        entry({ gitBranch: 'feat/ET-12-login' }),
        entry({ cwd: '/w/et-123', costUsd: null }),
        entry({ account: '=cmd,"x"', cwd: '/w/other' })
      ],
      [
        { id: 'ET-12', tokens: 9999, costUsd: 99 },
        { id: 'ET-123', tokens: null, costUsd: null },
        { id: 'ET-7', tokens: 500, costUsd: 2 }
      ]
    )
    expect(rollup.byTicket.map((row) => [row.key, row.total, row.costUsd, row.unpriced])).toEqual([
      ['ET-7', 500, 2, 0],
      ['ET-12', 1110, 0.5, 0],
      ['(no ticket)', 1110, 0.5, 0],
      ['ET-123', 1110, 0, 1110]
    ])
    expect(rollup.byDay).toMatchObject([{ key: '2026-03-10', total: 3330, costUsd: 1 }])
    expect(usageCsv(rollup, 0.5)).toContain(`account,"'=cmd,""x""",100,10,1000,1110,0.5000,0.2500`)
  })
})
