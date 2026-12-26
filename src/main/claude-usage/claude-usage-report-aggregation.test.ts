import { assert, expect, it } from 'vitest'
import { buildBreakdown } from './claude-usage-report-aggregation'
import { aggregateClaudeUsage } from './usage-aggregation'
import type { ClaudeUsageAttributedTurn, ClaudeUsagePersistedState } from './types'

function turn(
  overrides: Partial<ClaudeUsageAttributedTurn> & {
    sessionId: string
    timestamp: string
    model: string | null
  }
): ClaudeUsageAttributedTurn {
  return {
    day: '2026-10-09',
    cwd: '/repo/wt',
    gitBranch: 'main',
    projectKey: 'repo::wt',
    projectLabel: 'wt',
    repoId: 'repo',
    worktreeId: 'repo::wt',
    inputTokens: 100,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheWrite1hTokens: 0,
    ...overrides
  }
}

function persistedState(turns: ClaudeUsageAttributedTurn[]): ClaudeUsagePersistedState {
  const { sessions, dailyAggregates } = aggregateClaudeUsage(turns)
  return {
    schemaVersion: 7,
    worktreeFingerprint: null,
    processedFiles: [],
    sessions,
    dailyAggregates,
    scanState: {
      enabled: true,
      lastScanStartedAt: null,
      lastScanCompletedAt: null,
      lastScanError: null
    }
  }
}

it('counts every model used in a session and deduplicates fast and standard turns of the same model', () => {
  const state = persistedState([
    turn({
      sessionId: 's1',
      timestamp: '2026-10-09T12:00:00.000Z',
      model: 'claude-opus-4-6 (fast)',
      inputTokens: 100
    }),
    turn({
      sessionId: 's1',
      timestamp: '2026-10-09T12:01:00.000Z',
      model: 'claude-haiku-4-5',
      inputTokens: 40
    }),
    turn({
      sessionId: 's1',
      timestamp: '2026-10-09T12:02:00.000Z',
      model: 'claude-opus-4-6',
      inputTokens: 200
    })
  ])

  const breakdown = buildBreakdown(state, 'all', 'all', 'model')

  expect(breakdown.map((row) => [row.key, row.sessions, row.turns])).toEqual([
    ['claude-opus-4-6', 1, 2],
    ['claude-haiku-4-5', 1, 1]
  ])
})

it('counts only in-scope models for mixed Orca and outside-Orca sessions', () => {
  const state = persistedState([
    turn({
      sessionId: 'mixed',
      timestamp: '2026-10-09T12:00:00.000Z',
      model: 'claude-opus-4-6',
      inputTokens: 300
    }),
    turn({
      sessionId: 'mixed',
      timestamp: '2026-10-09T12:05:00.000Z',
      model: 'claude-sonnet-4-6',
      projectKey: '/outside',
      projectLabel: 'outside',
      repoId: null,
      worktreeId: null,
      inputTokens: 200
    }),
    turn({
      sessionId: 'orca-sonnet',
      timestamp: '2026-10-09T12:10:00.000Z',
      model: 'claude-sonnet-4-6',
      inputTokens: 100
    })
  ])

  const breakdown = buildBreakdown(state, 'orca', 'all', 'model')

  expect(breakdown.map((row) => [row.key, row.sessions])).toEqual([
    ['claude-opus-4-6', 1],
    ['claude-sonnet-4-6', 1]
  ])
})

it('keeps legacy v4 session.model fallback alongside v5 multi-model sessions', () => {
  const state = persistedState([
    turn({
      sessionId: 'v4-session',
      timestamp: '2026-10-09T12:00:00.000Z',
      model: 'claude-sonnet-4-6',
      inputTokens: 150
    }),
    turn({
      sessionId: 'v5-session',
      timestamp: '2026-10-09T12:05:00.000Z',
      model: 'claude-haiku-4-5',
      inputTokens: 50
    }),
    turn({
      sessionId: 'v5-session',
      timestamp: '2026-10-09T12:06:00.000Z',
      model: 'claude-sonnet-4-6',
      inputTokens: 200
    })
  ])
  const v4Session = state.sessions.find((session) => session.sessionId === 'v4-session')
  assert.isDefined(v4Session)
  delete v4Session.locationBreakdown[0].byModel

  expect(
    buildBreakdown(state, 'all', 'all', 'model').map((row) => [row.key, row.sessions])
  ).toEqual([
    ['claude-sonnet-4-6', 2],
    ['claude-haiku-4-5', 1]
  ])
  expect(
    buildBreakdown(state, 'orca', 'all', 'model').map((row) => [row.key, row.sessions])
  ).toEqual([
    ['claude-sonnet-4-6', 2],
    ['claude-haiku-4-5', 1]
  ])
})
