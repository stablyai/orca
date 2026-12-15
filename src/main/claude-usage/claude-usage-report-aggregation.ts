import {
  countUsageDailySessions,
  applyUsageBreakdownSessionCounts
} from '../usage/usage-session-selection'
import { highestUsageKey } from '../usage/rollups/highest-usage-key'
import type {
  ClaudeUsageBreakdownKind,
  ClaudeUsageBreakdownRow,
  ClaudeUsageDailyPoint,
  ClaudeUsageRange,
  ClaudeUsageScope,
  ClaudeUsageSummary
} from '../../shared/agent-usage/analytics/claude-usage-types'
import type { ClaudeUsageDailyAggregate, ClaudeUsagePersistedState } from './types'
import { estimateCostUsd } from './claude-model-pricing'
import { addBillableTokens, NO_TOKENS, type ClaudeBillableTokens } from './claude-billable-tokens'
import { getFilteredDaily, getFilteredSessions } from './claude-usage-scope-filters'

/** Shared pricing for Stats & Usage and the today read; `visit` lets a caller total its own fields in the same pass. */
export function priceClaudeDailyRows(
  rows: readonly ClaudeUsageDailyAggregate[],
  visit?: (row: ClaudeUsageDailyAggregate) => void
): {
  estimatedCostUsd: number | null
  hasUnpricedModels: boolean
} {
  let estimatedCostUsd = 0
  let hasAnyBillableCost = false
  let hasUnpricedModels = false
  for (const row of rows) {
    visit?.(row)
    const cost = estimateCostUsd(row.model, row)
    if (cost !== null) {
      hasAnyBillableCost = true
      estimatedCostUsd += cost
    } else if (row.model !== null) {
      hasUnpricedModels = true
    }
  }
  return { estimatedCostUsd: hasAnyBillableCost ? estimatedCostUsd : null, hasUnpricedModels }
}

export function buildSummary(
  state: ClaudeUsagePersistedState,
  scope: ClaudeUsageScope,
  range: ClaudeUsageRange
): ClaudeUsageSummary {
  const filteredDaily = getFilteredDaily(state, scope, range)
  const filteredSessions = getFilteredSessions(state, scope, range)

  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let turns = 0
  let zeroCacheReadTurns = 0
  const byModel = new Map<string, number>()
  const byProject = new Map<string, number>()

  const price = priceClaudeDailyRows(filteredDaily, (row) => {
    inputTokens += row.inputTokens
    outputTokens += row.outputTokens
    cacheReadTokens += row.cacheReadTokens
    cacheWriteTokens += row.cacheWriteTokens
    turns += row.turnCount
    zeroCacheReadTurns += row.zeroCacheReadTurnCount
    const modelKey = row.model ?? 'Unknown model'
    const totalTokens =
      row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens
    byModel.set(modelKey, (byModel.get(modelKey) ?? 0) + totalTokens)
    byProject.set(row.projectLabel, (byProject.get(row.projectLabel) ?? 0) + totalTokens)
  })

  const topModel = highestUsageKey(byModel)
  const topProject = highestUsageKey(byProject)

  return {
    scope,
    range,
    sessions: countUsageDailySessions(filteredDaily, filteredSessions.length),
    turns,
    zeroCacheReadTurns,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheReuseRate:
      inputTokens + cacheReadTokens > 0 ? cacheReadTokens / (inputTokens + cacheReadTokens) : null,
    ...price,
    topModel,
    topProject,
    // Scope the empty state to the selected filters, not all persisted usage.
    hasAnyClaudeData: filteredSessions.length > 0 || filteredDaily.length > 0
  }
}

export function buildDaily(
  state: ClaudeUsagePersistedState,
  scope: ClaudeUsageScope,
  range: ClaudeUsageRange
): ClaudeUsageDailyPoint[] {
  const byDay = new Map<string, ClaudeUsageDailyPoint>()
  for (const row of getFilteredDaily(state, scope, range)) {
    const existing = byDay.get(row.day) ?? {
      day: row.day,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0
    }
    existing.inputTokens += row.inputTokens
    existing.outputTokens += row.outputTokens
    existing.cacheReadTokens += row.cacheReadTokens
    existing.cacheWriteTokens += row.cacheWriteTokens
    byDay.set(row.day, existing)
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day))
}

export function buildBreakdown(
  state: ClaudeUsagePersistedState,
  scope: ClaudeUsageScope,
  range: ClaudeUsageRange,
  kind: ClaudeUsageBreakdownKind
): ClaudeUsageBreakdownRow[] {
  const rows = new Map<string, ClaudeUsageBreakdownRow>()
  // Keep pricing-only token splits separate from renderer rows.
  const billableByKey = new Map<string, ClaudeBillableTokens>()
  const filteredDaily = getFilteredDaily(state, scope, range)
  const filteredSessions = getFilteredSessions(state, scope, range)

  for (const daily of filteredDaily) {
    const key = kind === 'model' ? (daily.model ?? 'unknown') : daily.projectKey
    const label = kind === 'model' ? (daily.model ?? 'Unknown model') : daily.projectLabel
    const existing = rows.get(key) ?? {
      key,
      label,
      sessions: 0,
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedCostUsd: null
    }
    existing.turns += daily.turnCount
    existing.inputTokens += daily.inputTokens
    existing.outputTokens += daily.outputTokens
    existing.cacheReadTokens += daily.cacheReadTokens
    existing.cacheWriteTokens += daily.cacheWriteTokens
    billableByKey.set(key, addBillableTokens(billableByKey.get(key) ?? NO_TOKENS, daily))
    rows.set(key, existing)
  }

  for (const session of filteredSessions) {
    if (kind === 'model') {
      const key = session.model ?? 'unknown'
      const row = rows.get(key)
      if (row) {
        row.sessions++
      }
      continue
    }
    const matchingLocations = session.locationBreakdown.filter((entry) =>
      scope === 'all' ? true : entry.worktreeId !== null
    )
    const seen = new Set<string>()
    for (const location of matchingLocations) {
      if (seen.has(location.locationKey)) {
        continue
      }
      seen.add(location.locationKey)
      const row = rows.get(location.locationKey)
      if (row) {
        row.sessions++
      }
    }
  }

  for (const row of rows.values()) {
    if (kind === 'model') {
      row.estimatedCostUsd = estimateCostUsd(row.key, billableByKey.get(row.key) ?? NO_TOKENS)
    }
  }

  applyUsageBreakdownSessionCounts(rows.values(), filteredDaily, kind)
  return [...rows.values()].sort((left, right) => {
    const leftTotal = left.inputTokens + left.outputTokens
    const rightTotal = right.inputTokens + right.outputTokens
    return rightTotal - leftTotal
  })
}
