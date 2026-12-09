import { expect, it } from 'vitest'
import { SessionDailyBuilder } from './session-daily-builder'
import {
  sessionDailyRow,
  validSessionDailyProjection,
  sealSessionDailyProjection
} from './session-daily-projection'
import type { ClaudeUsageDailyAggregate } from '../../claude-usage/types'
import { mergeClaudeDailyAggregates } from '../../claude-usage/usage-aggregation'

it('preserves corrections, long-context subsets and distinct sessions through the compact report round trip', () => {
  const row: ClaudeUsageDailyAggregate = {
    sessionId: 'chat',
    day: '2026-12-07',
    model: 'claude-sonnet-4-6',
    projectKey: 'folder',
    projectLabel: 'folder',
    repoId: null,
    worktreeId: null,
    turnCount: 1,
    zeroCacheReadTurnCount: 0,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 30,
    cacheWriteTokens: 10,
    cacheWrite1hTokens: 5,
    longContext: {
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 30,
      cacheWriteTokens: 10,
      cacheWrite1hTokens: 5
    }
  }
  const rows = [row, row, { ...row, sessionId: 'worker' }]
  const coarse = new Map<string, ClaudeUsageDailyAggregate>()
  mergeClaudeDailyAggregates(coarse, rows, false)
  const daily = [...coarse.values()]
  const builder = new SessionDailyBuilder('claude')
  for (const source of rows) {
    builder.add(source)
  }
  const sessions = [{ sessionId: 'chat' }, { sessionId: 'worker' }]
  const packed = JSON.parse(JSON.stringify(builder.finish(sessions, daily)))
  const projection = validSessionDailyProjection(packed, 'claude', sessions, daily)
  expect(projection).toBeDefined()
  expect(projection!.rowCount).toBe(2)
  expect(sessionDailyRow(projection!, 0)).toEqual({
    sessionId: 'chat',
    day: '2026-12-07',
    model: 'claude-sonnet-4-6',
    projectKey: 'folder',
    projectLabel: 'folder',
    repoId: null,
    worktreeId: null,
    turnCount: 2,
    zeroCacheReadTurnCount: 0,
    inputTokens: 200,
    outputTokens: 40,
    cacheReadTokens: 60,
    cacheWriteTokens: 20,
    cacheWrite1hTokens: 10,
    longContext: {
      inputTokens: 200,
      outputTokens: 40,
      cacheReadTokens: 60,
      cacheWriteTokens: 20,
      cacheWrite1hTokens: 10
    }
  })
  expect(sessionDailyRow(projection!, 1).sessionId).toBe('worker')
  expect(daily[0].inputTokens).toBe(300)
  expect(
    validSessionDailyProjection(packed, 'claude', sessions, [{ ...daily[0], inputTokens: 301 }])
  ).toBeUndefined()
  packed.columns[2][0] = 999
  expect(validSessionDailyProjection(packed, 'claude', sessions, daily)).toBeUndefined()
})

it('rejects metadata expansion and stale details left by a report writer that does not understand the projection', () => {
  const builder = new SessionDailyBuilder('codex')
  const packed = builder.finish([], [])
  expect(
    validSessionDailyProjection(
      {
        ...packed,
        rowCount: Number.MAX_SAFE_INTEGER,
        columns: Array.from({ length: 12 }, () => 0)
      },
      'codex',
      [],
      []
    )
  ).toBeUndefined()
  expect(
    validSessionDailyProjection(packed, 'codex', [{ sessionId: 'new-session' }], [])
  ).toBeUndefined()
  expect(validSessionDailyProjection(undefined, 'codex', [], [])).toBeUndefined()
  const generation = { lastScanStartedAt: 1, lastScanCompletedAt: 2 }
  const sealed = sealSessionDailyProjection(packed, generation)
  expect(validSessionDailyProjection(sealed, 'codex', [], [], generation)).toBeDefined()
  expect(
    validSessionDailyProjection(sealed, 'codex', [], [], {
      lastScanStartedAt: 3,
      lastScanCompletedAt: 4
    })
  ).toBeUndefined()
})
