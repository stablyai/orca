import { describe, expect, it } from 'vitest'
import type { BotMemoryHistoryRow } from '../../../shared/bots/soul-memory/bot-memory-history'
import { linesToKeepOut } from './bot-memory-readd-guard'

const NOW = 1_700_000_000_000

const tidyUpRemoval = (
  line: string,
  id = 'row-1',
  at = NOW - 60_000,
  added: string[] = []
): BotMemoryHistoryRow => ({
  id,
  at,
  by: { kind: 'tidy-up' },
  change: {
    added: added.map((entry) => ({ line: entry, after: null })),
    removed: [{ line, after: null }]
  },
  undoable: true
})

const undoRow = (
  id: string,
  of: string,
  added: string[],
  removed: string[] = [],
  at = NOW - 30_000
): BotMemoryHistoryRow => ({
  id,
  at,
  by: { kind: 'undo', of },
  change: {
    added: added.map((line) => ({ line, after: null })),
    removed: removed.map((line) => ({ line, after: null }))
  },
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

  it('leaves in a fact restored by undo, both verbatim and reworded', () => {
    const moved = `- 2026-12-01 Web deploys freeze Friday evening${MARK}`
    const reworded = `- 2026-12-22 Web deploys freeze Friday evening UTC${MARK}`
    const history = [undoRow('row-2', 'row-1', [moved]), tidyUpRemoval(moved)]

    expect(linesToKeepOut([moved, reworded], history, '', NOW)).toEqual([])
  })

  it('leaves in only the fact restored by a partial undo', () => {
    const factA = `- 2026-12-01 Web deploys freeze Friday evening${MARK}`
    const factB = `- 2026-12-01 ${RETRY} 3 attempts`
    const row1: BotMemoryHistoryRow = {
      id: 'row-1',
      at: NOW - 60_000,
      by: { kind: 'tidy-up' },
      change: {
        added: [],
        removed: [
          { line: factA, after: null },
          { line: factB, after: null }
        ]
      },
      undoable: true
    }
    const row2 = undoRow('row-2', 'row-1', [factA])

    expect(linesToKeepOut([factA, factB], [row2, row1], '', NOW)).toEqual([factB])
  })

  it('keeps out a fact whose tidy-up undo was superseded and restored nothing', () => {
    const factA = `- 2026-12-01 ${RETRY} 3 attempts`
    const addedC1 = '- 2026-12-01 First newly added fact'
    const addedC2 = '- 2026-12-01 Second newly added fact'
    const row1 = tidyUpRemoval(factA, 'row-1', NOW - 60_000, [addedC1, addedC2])
    const row2 = undoRow('row-2', 'row-1', [], [addedC2])

    expect(linesToKeepOut([factA], [row2, row1], '', NOW)).toEqual([factA])
  })

  it('keeps out a fact again when the undo is undone, and leaves it in after a triple undo', () => {
    const factA = `- 2026-12-01 ${RETRY} 3 attempts`
    const row1 = tidyUpRemoval(factA, 'row-1', NOW - 120_000)
    const row2 = undoRow('row-2', 'row-1', [factA], [], NOW - 90_000)
    const row3 = undoRow('row-3', 'row-2', [], [factA], NOW - 60_000)
    const row4 = undoRow('row-4', 'row-3', [factA], [], NOW - 30_000)

    expect(linesToKeepOut([factA], [row3, row2, row1], '', NOW)).toEqual([factA])
    expect(linesToKeepOut([factA], [row4, row3, row2, row1], '', NOW)).toEqual([])
  })

  it('keeps out a fact removed again by a later tidy-up after an earlier tidy-up was undone', () => {
    const factA = `- 2026-12-01 ${RETRY} 3 attempts`
    const row1 = tidyUpRemoval(factA, 'row-1', NOW - 120_000)
    const row2 = undoRow('row-2', 'row-1', [factA], [], NOW - 90_000)
    const row3 = tidyUpRemoval(factA, 'row-3', NOW - 60_000)

    expect(linesToKeepOut([factA], [row3, row2, row1], '', NOW)).toEqual([factA])
  })

  it('leaves in a fact two tidy-ups removed once the later one is undone', () => {
    const fact = `- 2026-12-01 ${RETRY} 3 attempts`
    const history = [
      undoRow('row-3', 'row-2', [fact]),
      tidyUpRemoval(fact, 'row-2', NOW - 60_000),
      tidyUpRemoval(fact, 'row-1', NOW - 120_000)
    ]

    expect(linesToKeepOut([fact], history, '', NOW)).toEqual([])
  })
})
