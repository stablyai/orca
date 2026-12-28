import type {
  BotUsageCounts,
  BotUsageProviderReport,
  BotUsageQueryInput
} from '../../../shared/agent-usage/analytics/bot-usage'
import type { ClaudeUsageDailyAggregate } from '../../claude-usage/types'
import type { CodexUsageDailyAggregate } from '../../codex-usage/types'
import { estimateCostUsd as claudeCost } from '../../claude-usage/claude-model-pricing'
import { estimateCostUsd as codexCost } from '../../codex-usage/codex-usage-cost-estimate'
import {
  sessionDailyRow,
  sessionDailyValue,
  type SessionDailyProjection
} from './session-daily-projection'
import { usageDailyAggregateKey } from '../rollups/usage-rollup-records'

type Row = ClaudeUsageDailyAggregate | CodexUsageDailyAggregate
type Index = {
  sessions: Map<string, number[]>
  days: Map<string, { usage: BotUsageCounts; legacyRows: number }>
  rowAt: (index: number) => Row
}
const indexes = new WeakMap<object, Index>()

function indexRows(rows: readonly Row[], projection?: SessionDailyProjection): Index {
  const key = projection ?? rows
  const kept = indexes.get(key)
  if (kept) {
    return kept
  }
  if (projection) {
    const index = indexProjection(rows, projection)
    indexes.set(key, index)
    return index
  }
  const rowAt = (index: number) => rows[index]
  const index: Index = { sessions: new Map(), days: new Map(), rowAt }
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rowAt(rowIndex)
    const day = index.days.get(row.day)
    index.days.set(row.day, {
      usage: addBotUsageCounts(day?.usage ?? null, counts(row)),
      legacyRows: (day?.legacyRows ?? 0) + Number(!row.sessionId)
    })
    if (!row.sessionId) {
      continue
    }
    const session = index.sessions.get(row.sessionId)
    if (session) {
      session.push(rowIndex)
    } else {
      index.sessions.set(row.sessionId, [rowIndex])
    }
  }
  indexes.set(key, index)
  return index
}

function indexProjection(rows: readonly Row[], projection: SessionDailyProjection): Index {
  const index: Index = {
    sessions: new Map(),
    days: new Map(),
    rowAt: (row) => sessionDailyRow(projection, row)
  }
  const dimensionRows = new Uint32Array(projection.dimensions.length)
  const inferredRows = new Uint32Array(projection.dimensions.length)
  const legacyRows = new Uint32Array(projection.dimensions.length)
  for (let row = 0; row < projection.rowCount; row++) {
    const session = sessionDailyValue(projection, 0, row)
    const dimension = sessionDailyValue(projection, 1, row)
    dimensionRows[dimension]++
    if (projection.provider === 'codex') {
      inferredRows[dimension] += sessionDailyValue(projection, 8, row)
    }
    if (session < 0) {
      legacyRows[dimension]++
      continue
    }
    const id = projection.sessions[session]
    const entries = index.sessions.get(id)
    if (entries) {
      entries.push(row)
    } else {
      index.sessions.set(id, [row])
    }
  }
  const coarse = new Map(rows.map((row) => [usageDailyAggregateKey(row, false), row]))
  for (let dimension = 0; dimension < projection.dimensions.length; dimension++) {
    const row = coarse.get(usageDailyAggregateKey(projection.dimensions[dimension], false))!
    const usage = counts(row)
    usage.rows = dimensionRows[dimension]
    usage.unpricedRows = usage.estimatedCostUsd === null ? usage.rows : 0
    usage.inferredPricingRows = inferredRows[dimension]
    const day = index.days.get(row.day)
    index.days.set(row.day, {
      usage: addBotUsageCounts(day?.usage ?? null, usage),
      legacyRows: (day?.legacyRows ?? 0) + legacyRows[dimension]
    })
  }
  return index
}

function counts(row: Row): BotUsageCounts {
  const claude = 'cacheReadTokens' in row
  const read = claude ? row.cacheReadTokens : row.cachedInputTokens
  const write = row.cacheWriteTokens
  // Codex counts cache reads and writes inside its input.
  const input = claude ? row.inputTokens : Math.max(0, row.inputTokens - read - write)
  const price = claude ? claudeCost(row.model, row) : codexCost(row.model, row)
  return {
    inputTokens: input,
    cacheReadTokens: read,
    cacheWriteTokens: write,
    outputTokens: row.outputTokens,
    reasoningOutputTokens: claude ? null : row.reasoningOutputTokens,
    totalTokens: input + read + write + row.outputTokens,
    estimatedCostUsd: price,
    pricedSubtotalUsd: price,
    unpricedRows: price === null ? 1 : 0,
    inferredPricing: !claude && row.hasInferredPricing,
    inferredPricingRows: !claude && row.hasInferredPricing ? 1 : 0,
    rows: 1
  }
}

export function addBotUsageCounts(
  total: BotUsageCounts | null,
  next: BotUsageCounts
): BotUsageCounts {
  if (!total) {
    return { ...next }
  }
  total.inputTokens += next.inputTokens
  total.cacheReadTokens += next.cacheReadTokens
  total.cacheWriteTokens += next.cacheWriteTokens
  total.outputTokens += next.outputTokens
  total.reasoningOutputTokens =
    total.reasoningOutputTokens === null || next.reasoningOutputTokens === null
      ? null
      : total.reasoningOutputTokens + next.reasoningOutputTokens
  total.totalTokens += next.totalTokens
  total.estimatedCostUsd =
    total.estimatedCostUsd === null || next.estimatedCostUsd === null
      ? null
      : total.estimatedCostUsd + next.estimatedCostUsd
  total.pricedSubtotalUsd =
    total.pricedSubtotalUsd === null && next.pricedSubtotalUsd === null
      ? null
      : (total.pricedSubtotalUsd ?? 0) + (next.pricedSubtotalUsd ?? 0)
  total.unpricedRows += next.unpricedRows
  total.inferredPricing ||= next.inferredPricing
  total.inferredPricingRows += next.inferredPricingRows
  total.rows += next.rows
  return total
}

function subtract(
  host: BotUsageCounts | null,
  attributed: BotUsageCounts | null
): BotUsageCounts | null {
  if (!host) {
    return null
  }
  if (!attributed) {
    return host
  }
  if (host.rows === attributed.rows) {
    return {
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: host.reasoningOutputTokens === null ? null : 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      pricedSubtotalUsd: 0,
      unpricedRows: 0,
      inferredPricing: false,
      inferredPricingRows: 0,
      rows: 0
    }
  }
  for (const field of [
    'inputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'outputTokens',
    'totalTokens',
    'unpricedRows',
    'inferredPricingRows',
    'rows'
  ] as const) {
    host[field] -= attributed[field]
  }
  if (host.reasoningOutputTokens !== null) {
    host.reasoningOutputTokens -= attributed.reasoningOutputTokens ?? 0
  }
  host.pricedSubtotalUsd =
    host.rows === host.unpricedRows
      ? null
      : Math.max(0, (host.pricedSubtotalUsd ?? 0) - (attributed.pricedSubtotalUsd ?? 0))
  host.estimatedCostUsd = host.unpricedRows > 0 ? null : host.pricedSubtotalUsd
  host.inferredPricing = host.inferredPricingRows > 0
  return host
}

export function queryBotUsage(
  provider: BotUsageProviderReport['provider'],
  rows: readonly Row[],
  scanState: BotUsageProviderReport['scanState'],
  query: BotUsageQueryInput,
  projection?: SessionDailyProjection
): BotUsageProviderReport {
  const index = indexRows(rows, projection)
  const inRange = (row: Row) => row.day >= query.from && row.day <= query.to
  const owners = new Map<string, BotUsageQueryInput['claims'][number] | null>()
  const entities = new Map<string, BotUsageProviderReport['entities'][number]>()
  const shownEntities = new Set<string>()
  for (const claim of query.claims) {
    const measurements = index.sessions.get(claim.sessionId)
    if (!measurements?.length || measurements.some((row) => inRange(index.rowAt(row)))) {
      shownEntities.add(claim.entityId)
    }
    if (owners.has(claim.sessionId)) {
      const previous = owners.get(claim.sessionId)
      if (
        previous?.entityId !== claim.entityId ||
        previous?.chatId !== claim.chatId ||
        previous?.kind !== claim.kind
      ) {
        owners.set(claim.sessionId, null)
      }
    } else {
      owners.set(claim.sessionId, claim)
    }
    if (!entities.has(claim.entityId)) {
      entities.set(claim.entityId, { ...claim, usage: null })
    }
  }
  for (const sessionId of query.excludedSessionIds) {
    owners.set(sessionId, null)
  }
  let total: BotUsageCounts | null = null
  let unmatchedHostUsage: BotUsageCounts | null = null
  let legacyRows = 0
  for (const [day, entry] of index.days) {
    if (day < query.from || day > query.to) {
      continue
    }
    unmatchedHostUsage = addBotUsageCounts(unmatchedHostUsage, entry.usage)
    legacyRows += entry.legacyRows
  }
  let excludedSessions = 0
  for (const [sessionId, owner] of owners) {
    const session = index.sessions.get(sessionId) ?? []
    if (owner === null) {
      if (session.some((rowIndex) => inRange(index.rowAt(rowIndex)))) {
        excludedSessions++
      }
      continue
    }
    for (const rowIndex of session) {
      const row = index.rowAt(rowIndex)
      if (!inRange(row)) {
        continue
      }
      const usage = counts(row)
      if (owner) {
        const entity = entities.get(owner.entityId)!
        entity.usage = addBotUsageCounts(entity.usage, usage)
        total = addBotUsageCounts(total, usage)
      }
    }
  }
  unmatchedHostUsage = subtract(unmatchedHostUsage, total)
  return {
    provider,
    scanState: {
      enabled: scanState.enabled,
      isScanning: scanState.isScanning,
      lastScanCompletedAt: scanState.lastScanCompletedAt,
      lastScanError: scanState.lastScanError
        ? 'Usage scan failed; cached data may be incomplete.'
        : null
    },
    total,
    entities: [...entities.values()].filter((entity) => shownEntities.has(entity.entityId)),
    outsideRangeEntities: entities.size - shownEntities.size,
    unmatchedHostUsage,
    unmatchedHostUsageScope: 'host-range-minus-selected-bot',
    legacyRows,
    excludedSessions
  }
}
