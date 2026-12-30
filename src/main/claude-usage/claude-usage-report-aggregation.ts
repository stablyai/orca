import { highestUsageKey, highestUsageProjectLabel } from '../usage/rollups/highest-usage-key'
import type {
  ClaudeUsageBreakdownKind,
  ClaudeUsageBreakdownRow,
  ClaudeUsageDailyPoint,
  ClaudeUsageRange,
  ClaudeUsageScope,
  ClaudeUsageSummary
} from '../../shared/agent-usage/analytics/claude-usage-types'
import type {
  ClaudeUsageDailyAggregate,
  ClaudeUsageLocationBreakdown,
  ClaudeUsagePersistedState,
  ClaudeUsageSession
} from './types'
import { estimateCostUsd, withoutFastLabel } from './claude-model-pricing'
import {
  addBillableTokens,
  NO_TOKENS,
  totalClaudeTokens,
  type ClaudeBillableTokens
} from './claude-billable-tokens'
import { getFilteredDaily, getFilteredSessions } from './claude-usage-scope-filters'
import {
  getLocalUsageDay,
  getUsageRangeCutoff
} from '../usage/reporting/range-query/usage-calendar-range'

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
    const modelKey = withoutFastLabel(row.model ?? 'Unknown model')
    const rowTokens = totalClaudeTokens(row)
    byModel.set(modelKey, (byModel.get(modelKey) ?? 0) + rowTokens)
    byProject.set(row.projectKey, (byProject.get(row.projectKey) ?? 0) + rowTokens)
  })

  const topModel = highestUsageKey(byModel)
  const topProject = highestUsageProjectLabel(byProject, filteredDaily)

  return {
    scope,
    range,
    sessions: filteredSessions.length,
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

function scopedSessionModels(
  session: ClaudeUsageSession,
  matchingLocations: readonly ClaudeUsageLocationBreakdown[],
  scope: ClaudeUsageScope
): (string | null)[] {
  if (matchingLocations.length === 0) {
    return scope === 'all' ? [session.model] : []
  }
  const models: (string | null)[] = []
  for (const location of matchingLocations) {
    if (location.byModel && location.byModel.length > 0) {
      for (const entry of location.byModel) {
        models.push(entry.model)
      }
    } else {
      models.push(session.model)
    }
  }
  return models
}

export function buildBreakdown(
  state: ClaudeUsagePersistedState,
  scope: ClaudeUsageScope,
  range: ClaudeUsageRange,
  kind: ClaudeUsageBreakdownKind
): ClaudeUsageBreakdownRow[] {
  const rows = new Map<string, ClaudeUsageBreakdownRow>()
  // Fast and standard turns share a renderer row but are priced apart.
  const billableByModel = new Map<string | null, ClaudeBillableTokens>()
  const filteredDaily = getFilteredDaily(state, scope, range)
  const filteredSessions = getFilteredSessions(state, scope, range)
  const cutoff = getUsageRangeCutoff(range)

  for (const daily of filteredDaily) {
    const key = kind === 'model' ? withoutFastLabel(daily.model ?? 'unknown') : daily.projectKey
    const label =
      kind === 'model' ? withoutFastLabel(daily.model ?? 'Unknown model') : daily.projectLabel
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
    billableByModel.set(
      daily.model,
      addBillableTokens(billableByModel.get(daily.model) ?? NO_TOKENS, daily)
    )
    rows.set(key, existing)
  }

  for (const session of filteredSessions) {
    const matchingLocations = session.locationBreakdown.filter((entry) =>
      scope === 'all' ? true : entry.worktreeId !== null
    )
    const seen = new Set<string>()
    if (kind === 'model') {
      // Models are stored without a day, so a session older than the range can only vouch for its last one.
      const startDay = getLocalUsageDay(session.firstTimestamp)
      const startedInRange = !cutoff || (startDay !== null && startDay >= cutoff)
      const models = startedInRange
        ? scopedSessionModels(session, matchingLocations, scope)
        : [session.model]
      for (const model of models) {
        const key = withoutFastLabel(model ?? 'unknown')
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        const row = rows.get(key)
        if (row) {
          row.sessions++
        }
      }
      continue
    }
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

  if (kind === 'model') {
    for (const [model, tokens] of billableByModel) {
      const row = rows.get(withoutFastLabel(model ?? 'unknown'))
      const cost = estimateCostUsd(model, tokens)
      if (row && cost !== null) {
        row.estimatedCostUsd = (row.estimatedCostUsd ?? 0) + cost
      }
    }
  }

  return [...rows.values()].sort(
    (left, right) => totalClaudeTokens(right) - totalClaudeTokens(left)
  )
}
