import { describe, expect, it } from 'vitest'
import type { ClaudeUsageDailyAggregate } from '../../../claude-usage/types'
import type { CodexUsageDailyAggregate } from '../../../codex-usage/types'
import { claudeTokenDays, codexOpenCodeTokenDays } from './agent-token-usage'

const NOW = new Date('2026-12-28T12:00:00')

function makeClaudeRows(expiredCount: number, includeEligible: boolean) {
  let expiredReads = 0
  const rows: ClaudeUsageDailyAggregate[] = []
  for (let i = 0; i < expiredCount; i += 1) {
    const row = {
      day: '2025-02-11',
      model: null,
      projectKey: `p-${i}`,
      projectLabel: 'p',
      repoId: 'repo-1',
      worktreeId: `wt-${i}`,
      turnCount: 1,
      zeroCacheReadTurnCount: 0,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheWrite1hTokens: 0
    }
    Object.defineProperty(row, 'inputTokens', {
      enumerable: true,
      get() {
        expiredReads += 1
        return 10
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row defines every ClaudeUsageDailyAggregate field plus getter probe.
    rows.push(row as unknown as ClaudeUsageDailyAggregate)
  }
  if (includeEligible) {
    rows.push({
      day: '2026-12-27',
      model: null,
      projectKey: 'p-live',
      projectLabel: 'p',
      repoId: 'repo-1',
      worktreeId: 'wt-live',
      turnCount: 1,
      zeroCacheReadTurnCount: 0,
      inputTokens: 10,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheWrite1hTokens: 0
    })
  }
  return { rows, getExpiredReads: () => expiredReads }
}

function makeCodexRows(expiredCount: number, includeEligible: boolean) {
  let expiredReads = 0
  const rows: CodexUsageDailyAggregate[] = []
  for (let i = 0; i < expiredCount; i += 1) {
    const row = {
      day: '2025-02-11',
      model: null,
      projectKey: `p-${i}`,
      projectLabel: 'p',
      repoId: 'repo-1',
      worktreeId: `wt-${i}`,
      eventCount: 1,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 1,
      reasoningOutputTokens: 0,
      totalTokens: 11,
      hasInferredPricing: false,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    }
    Object.defineProperty(row, 'inputTokens', {
      enumerable: true,
      get() {
        expiredReads += 1
        return 10
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row defines every CodexUsageDailyAggregate field plus getter probe.
    rows.push(row as unknown as CodexUsageDailyAggregate)
  }
  if (includeEligible) {
    rows.push({
      day: '2026-12-27',
      model: null,
      projectKey: 'p-live',
      projectLabel: 'p',
      repoId: 'repo-1',
      worktreeId: 'wt-live',
      eventCount: 1,
      inputTokens: 10,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 1,
      reasoningOutputTokens: 0,
      totalTokens: 11,
      hasInferredPricing: false,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    })
  }
  return { rows, getExpiredReads: () => expiredReads }
}

describe('agent token day selectors scale contract', () => {
  it.each([750, 7_500])(
    'reads zero expired token rows at N=%i for both claude and codex/opencode selectors',
    (n) => {
      const expected = [
        {
          day: '2026-12-27',
          input_tokens: 10,
          output_tokens: 1,
          cached_input_tokens: 0,
          cache_write_input_tokens: 0
        }
      ]

      const claude = makeClaudeRows(n, true)
      expect(claudeTokenDays(claude.rows, NOW)).toEqual(expected)
      expect(claude.getExpiredReads()).toBe(0)

      const claudeOldOnly = makeClaudeRows(n, false)
      expect(claudeTokenDays(claudeOldOnly.rows, NOW)).toEqual([])
      expect(claudeOldOnly.getExpiredReads()).toBe(0)

      const codex = makeCodexRows(n, true)
      expect(codexOpenCodeTokenDays(codex.rows, NOW)).toEqual(expected)
      expect(codex.getExpiredReads()).toBe(0)

      const codexOldOnly = makeCodexRows(n, false)
      expect(codexOpenCodeTokenDays(codexOldOnly.rows, NOW)).toEqual([])
      expect(codexOldOnly.getExpiredReads()).toBe(0)
    }
  )
})
