import { ensureNumber } from '../usage/source-input/usage-record-coercion'
import { extractString } from '../../shared/text/trimmed-string'
import { resolveCopilotTokenRates } from './copilot-model-pricing'
import type { CopilotUsageParsedEvent, CopilotUsageRow } from './types'

function parseTimestamp(value: string | null): string | null {
  if (!value?.trim()) {
    return null
  }
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function resolveModel(row: CopilotUsageRow): string | null {
  return extractString(row.copilot_usage_model) ?? extractString(row.model) ?? null
}

/** Copilot reports cache and reasoning as subsets of input/output token counts; Claude subset layout unverified (R3). */
export function parseCopilotUsageRow(row: CopilotUsageRow): CopilotUsageParsedEvent | null {
  const inputTokens = ensureNumber(row.input_tokens)
  const outputTokens = ensureNumber(row.output_tokens)
  const cacheReadTokens = Math.min(ensureNumber(row.cache_read_tokens), inputTokens)
  const cacheWriteTokens = Math.min(
    ensureNumber(row.cache_write_tokens),
    Math.max(inputTokens - cacheReadTokens, 0)
  )
  const cachedInputTokens = cacheReadTokens + cacheWriteTokens
  const reasoningOutputTokens = Math.min(ensureNumber(row.reasoning_tokens), outputTokens)
  const totalTokens = inputTokens + outputTokens
  if (totalTokens <= 0) {
    return null
  }
  const timestamp = parseTimestamp(row.created_at)
  if (!timestamp) {
    return null
  }
  const model = resolveModel(row)
  const eventId = extractString(row.event_id)
  // Rows predating the event_id column get a content key; the scanner adds a per-store ordinal.
  const eventKey = eventId
    ? `event:${row.session_id}:${eventId}`
    : `content:${row.session_id}|${timestamp}|${model ?? ''}|${inputTokens}|${outputTokens}|${cacheReadTokens}|${cacheWriteTokens}|${reasoningOutputTokens}`
  // Classify before aggregation so several short requests keep base rates.
  const rates = resolveCopilotTokenRates(model)
  const threshold = rates?.longContextThresholdTokens
  const isLongContext =
    rates?.longContext !== undefined && threshold !== undefined && inputTokens > threshold
  return {
    sessionId: row.session_id,
    timestamp,
    eventKey,
    model,
    cwd: extractString(row.cwd),
    inputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningOutputTokens,
    totalTokens,
    longContextInputTokens: isLongContext ? inputTokens : 0,
    longContextCachedInputTokens: isLongContext ? cachedInputTokens : 0,
    // Keep cache writes on the tier that produced them so mixed rollups stay accurate.
    longContextCacheWriteTokens: isLongContext ? cacheWriteTokens : 0,
    longContextOutputTokens: isLongContext ? outputTokens : 0
  }
}
