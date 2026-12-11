import {
  record,
  type JsonRecord
} from '../../shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-format'
import { ensureNumber } from '../usage/source-input/usage-record-coercion'
import { extractString } from '../../shared/text/trimmed-string'
import type { QwenUsageParsedEvent } from './types'

const LOCAL_DAY = /^\d{4}-\d{2}-\d{2}$/
const QWEN_TOKEN_USAGE_SCHEMA_VERSION = 1

function localDay(entry: JsonRecord): string | null {
  const day = extractString(entry.localDate)
  // Keep Qwen's calendar day so a scan host in another timezone does not shift the bucket.
  return day && LOCAL_DAY.test(day) ? day : null
}

function timestampIso(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
  }
  return null
}

/** Port of Qwen `outputIncludesThoughts(authType)`. */
export function qwenOutputIncludesThoughts(authType: string | null): boolean {
  return (
    authType === 'openai' ||
    authType === 'openai-responses' ||
    authType === 'qwen-oauth' ||
    authType === 'qwen-subscription'
  )
}

function isQwenTokenUsageRecord(parsed: JsonRecord): boolean {
  const schemaVersion = parsed.schemaVersion
  return (
    schemaVersion === undefined ||
    schemaVersion === null ||
    ensureNumber(schemaVersion) === QWEN_TOKEN_USAGE_SCHEMA_VERSION
  )
}

function eventKeyFor(
  entry: JsonRecord,
  tokens: Omit<QwenUsageParsedEvent, 'eventKey' | 'hasStableEventId'>
): { eventKey: string; hasStableEventId: boolean } {
  const stableId = extractString(entry.id)
  // Distinct prefixes keep an arbitrary id from colliding with a synthesized content key.
  if (stableId) {
    return { eventKey: `id:${stableId}`, hasStableEventId: true }
  }
  // Fall back when older builds omitted ids.
  return {
    eventKey: `c:${JSON.stringify([
      tokens.sessionId,
      tokens.timestamp,
      tokens.inputTokens,
      tokens.cachedInputTokens,
      tokens.outputTokens,
      tokens.reasoningOutputTokens,
      tokens.totalTokens,
      tokens.model
    ])}`,
    hasStableEventId: false
  }
}

function resolveTokenTotals(
  parsed: JsonRecord,
  authType: string | null
): {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
} | null {
  const inputTokens = ensureNumber(parsed.inputTokens)
  const rawOutputTokens = ensureNumber(parsed.outputTokens)
  const thoughtsTokens = ensureNumber(parsed.thoughtsTokens)
  const recordTotal = ensureNumber(parsed.totalTokens)

  let outputTokens: number
  let reasoningOutputTokens: number
  if (qwenOutputIncludesThoughts(authType)) {
    outputTokens = rawOutputTokens
    reasoningOutputTokens = Math.min(thoughtsTokens, outputTokens)
  } else {
    reasoningOutputTokens = thoughtsTokens
    outputTokens = rawOutputTokens + thoughtsTokens
  }

  const cachedInputTokens = Math.min(ensureNumber(parsed.cachedTokens), inputTokens)
  const componentTotal = inputTokens + outputTokens
  let totalTokens = componentTotal > 0 ? componentTotal : recordTotal
  if (componentTotal > 0 && recordTotal > 0) {
    // Stay inside Qwen's reported band when components and total disagree slightly.
    const low = Math.max(componentTotal, recordTotal) * 0.95
    const high = Math.min(componentTotal, recordTotal) * 1.05
    if (recordTotal >= low && recordTotal <= high) {
      totalTokens = Math.max(componentTotal, recordTotal)
    }
  }
  if (totalTokens <= 0) {
    return null
  }
  return { inputTokens, outputTokens, cachedInputTokens, reasoningOutputTokens, totalTokens }
}

export function parseQwenTokenUsageLine(
  line: string,
  cwdBySession: ReadonlyMap<string, string | null>
): QwenUsageParsedEvent | null {
  const trimmed = line.trim()
  if (!trimmed) {
    return null
  }
  let parsed: JsonRecord | undefined
  try {
    parsed = record(JSON.parse(trimmed))
  } catch {
    return null
  }
  if (!parsed || !isQwenTokenUsageRecord(parsed)) {
    return null
  }
  const sessionId = extractString(parsed.sessionId)
  const timestamp = timestampIso(parsed.timestamp)
  if (!sessionId || !timestamp) {
    return null
  }
  const totals = resolveTokenTotals(parsed, extractString(parsed.authType))
  if (!totals) {
    return null
  }
  const cwd = cwdBySession.get(sessionId) ?? null
  const model = extractString(parsed.model)
  const draft = {
    sessionId,
    timestamp,
    model,
    cwd,
    ...totals,
    localDay: localDay(parsed)
  }
  const { eventKey, hasStableEventId } = eventKeyFor(parsed, draft)
  return { ...draft, eventKey, hasStableEventId }
}
