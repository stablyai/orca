import { describe, expect, it } from 'vitest'
import type { BotMemoryHistoryRow } from '../../shared/bots/bot-memory-history'
import { linesToKeepOut } from './bot-memory-readd-guard'

const NOW = 1_700_000_000_000

const tidyUpRemoval = (line: string): BotMemoryHistoryRow => ({
  id: 'row-1',
  at: NOW - 60_000,
  by: { kind: 'tidy-up' },
  change: { added: [], removed: [{ line, after: null }] },
  undoable: true
})

describe('linesToKeepOut', () => {
  it('keeps out a reworded line of the same date that lost its source mark', () => {
    const moved =
      '- 2026-12-01 Shipped PR #420 for checkout retry logic \u00b7 from: Slack, Dana <https://acme.slack.com/archives/C01/p1700000>'
    const added = '- 2026-12-01 Shipped PR #420 for checkout retry'

    expect(linesToKeepOut([added], [tidyUpRemoval(moved)], '', NOW)).toEqual([added])
  })

  it.each([
    [
      'another PR number',
      '- 2026-12-01 Merged PR #420 for acme/web: checkout retry logic, tests green, deployed to staging',
      '- 2026-12-22 Merged PR #431 for acme/web: checkout retry logic, tests green, deployed to staging'
    ],
    [
      'a corrected value',
      '- 2026-12-01 Checkout service retry limit for failed card payments in production is 3 attempts',
      '- 2026-12-22 Checkout service retry limit for failed card payments in production is 5 attempts'
    ]
  ])('leaves in a newer line with the same template and %s', (_case, moved, added) => {
    expect(linesToKeepOut([added], [tidyUpRemoval(moved)], '', NOW)).toEqual([])
  })

  it('does not keep out an unrelated short fact sharing the same date and provenance mark', () => {
    const moved =
      '- 2026-12-01 Approved \u00b7 from: Slack, Dana <https://acme.slack.com/archives/C01/p1700000>'
    const added =
      '- 2026-12-01 Blocked \u00b7 from: Slack, Dana <https://acme.slack.com/archives/C01/p1700000>'

    expect(linesToKeepOut([added], [tidyUpRemoval(moved)], '', NOW)).toEqual([])
  })
})
