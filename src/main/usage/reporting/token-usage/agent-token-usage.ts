import type { AgentTokenCounts } from '#shared/telemetry/schemas/telemetry-agent-token-usage-schema'
import type { ClaudeUsageDailyAggregate } from '../../../claude-usage/types'
import type { CodexUsageDailyAggregate } from '../../../codex-usage/types'
import type { OpenCodeUsageDailyAggregate } from '../../../opencode-usage/types'
import { getLocalUsageDay, shiftDay } from '../range-query/usage-calendar-range'

/** Tokens Orca worktrees used on one local calendar day. */
export type AgentTokenDay = AgentTokenCounts & { day: string }

// Matches AgentTokenUsageReporter's 30-day lookback window so expired rows are never summed.
const LOOKBACK_DAYS = 30

function localDay(date: Date): string {
  return getLocalUsageDay(date.toISOString()) ?? date.toISOString().slice(0, 10)
}

/** Sums only finished local days within the lookback window; scanners keep rows sorted oldest first. */
function sumByDay<Row extends { day: string; worktreeId: string | null }>(
  rows: readonly Row[],
  counts: (row: Row) => AgentTokenCounts,
  now: Date
): AgentTokenDay[] {
  const today = localDay(now)
  const oldest = shiftDay(today, -LOOKBACK_DAYS)
  const byDay = new Map<string, AgentTokenDay>()
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]
    if (row.day >= today) {
      continue
    }
    if (row.day < oldest) {
      break
    }
    if (row.worktreeId === null) {
      continue
    }
    const add = counts(row)
    const total = byDay.get(row.day) ?? {
      day: row.day,
      input_tokens: 0,
      output_tokens: 0,
      cached_input_tokens: 0,
      cache_write_input_tokens: 0
    }
    total.input_tokens += Math.max(0, add.input_tokens)
    total.output_tokens += Math.max(0, add.output_tokens)
    total.cached_input_tokens += Math.max(0, add.cached_input_tokens)
    total.cache_write_input_tokens += Math.max(0, add.cache_write_input_tokens)
    byDay.set(row.day, total)
  }
  return [...byDay.values()].toReversed()
}

export function claudeTokenDays(
  rows: readonly ClaudeUsageDailyAggregate[],
  now: Date = new Date()
): AgentTokenDay[] {
  return sumByDay(
    rows,
    (row) => ({
      input_tokens: row.inputTokens,
      output_tokens: row.outputTokens,
      cached_input_tokens: row.cacheReadTokens,
      cache_write_input_tokens: row.cacheWriteTokens
    }),
    now
  )
}

export function codexOpenCodeTokenDays(
  rows: readonly (CodexUsageDailyAggregate | OpenCodeUsageDailyAggregate)[],
  now: Date = new Date()
): AgentTokenDay[] {
  return sumByDay(
    rows,
    (row) => {
      const cacheWrite = 'cacheWriteInputTokens' in row ? (row.cacheWriteInputTokens ?? 0) : 0
      // Codex/OpenCode include cache hits in input; Claude records them separately.
      return {
        input_tokens: row.inputTokens - row.cachedInputTokens,
        output_tokens: row.outputTokens,
        cached_input_tokens: row.cachedInputTokens - cacheWrite,
        cache_write_input_tokens: cacheWrite
      }
    },
    now
  )
}
