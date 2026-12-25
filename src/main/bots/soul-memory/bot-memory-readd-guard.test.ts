import { describe, expect, it } from 'vitest'
import type { BotMemoryHistoryRow } from '../../../shared/bots/soul-memory/bot-memory-history'
import { linesToKeepOut } from './bot-memory-readd-guard'

const NOW = 1_700_000_000_000

const tidyUpRemoval = (line: string): BotMemoryHistoryRow => ({
  id: 'row-1',
  at: NOW - 60_000,
  by: { kind: 'tidy-up' },
  change: { added: [], removed: [{ line, after: null }] },
  undoable: true
})

const MARK = ' \u00b7 from: Slack, Dana <https://acme.slack.com/archives/C01/p1700000>'
const RETRY = 'Checkout service retry limit for failed card payments in production is'
const DEPLOY = 'PR #420 for acme/web checkout retry logic, tests green, staging deploy:'

describe('linesToKeepOut', () => {
  it.each([
    [
      'an unrelated fact with the same date and mark',
      `- 2026-12-01 Approved${MARK}`,
      `- 2026-12-01 Blocked${MARK}`
    ],
    [
      'a changed value on the same date',
      `- 2026-12-01 ${RETRY} 3 attempts`,
      `- 2026-12-01 ${RETRY} 5 attempts`
    ],
    [
      'a changed status, the removed line marked',
      `- 2026-12-01 ${DEPLOY} pending${MARK}`,
      `- 2026-12-01 ${DEPLOY} merged`
    ]
  ])('leaves in %s', (_case, moved, added) => {
    expect(linesToKeepOut([added], [tidyUpRemoval(moved)], '', NOW)).toEqual([])
  })

  it.each([
    [
      'without one of its numbers',
      `- 2026-12-01 ${RETRY} 3 attempts (PR #420)`,
      `- 2026-12-01 ${RETRY} 3 attempts`
    ],
    [
      'with the same number written another way',
      `- 2026-12-01 ${RETRY} 3 attempts (PR #420)`,
      `- 2026-12-01 ${RETRY} 3x attempts (PR #420)`
    ],
    [
      'from the archive with the date it was moved',
      `- 2026-12-01 ${RETRY} three attempts`,
      `- 2026-12-01 ${RETRY} three attempts \u00b7 moved 2026-12-05`
    ],
    ['without its date', `- 2026-12-01 ${RETRY} 3 attempts`, `- ${RETRY} 3 attempts now`],
    [
      'under a new date with its mark copied',
      `- 2026-12-01 Web deploys freeze Friday evening${MARK}`,
      `- 2026-12-22 Web deploys freeze Friday evening UTC${MARK}`
    ]
  ])('keeps out a reworded line put back %s', (_case, moved, added) => {
    expect(linesToKeepOut([added], [tidyUpRemoval(moved)], '', NOW)).toEqual([added])
  })
})
