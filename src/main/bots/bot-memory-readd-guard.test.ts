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
  it('keeps out a reworded fact moved out with a date and provenance source mark', () => {
    const moved =
      '- 2026-12-01 Shipped PR #420 for checkout retry logic \u00b7 from: Slack, Dana <https://acme.slack.com/archives/C01/p1700000>'
    const added = '- 2026-12-22 Shipped PR #420 for checkout retry'

    expect(linesToKeepOut([added], [tidyUpRemoval(moved)], '', NOW)).toEqual([added])
  })

  it('does not keep out an unrelated short fact sharing the same date and provenance mark', () => {
    const moved =
      '- 2026-12-01 Approved \u00b7 from: Slack, Dana <https://acme.slack.com/archives/C01/p1700000>'
    const added =
      '- 2026-12-01 Blocked \u00b7 from: Slack, Dana <https://acme.slack.com/archives/C01/p1700000>'

    expect(linesToKeepOut([added], [tidyUpRemoval(moved)], '', NOW)).toEqual([])
  })
})
