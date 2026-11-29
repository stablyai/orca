import { readJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import { ensureNumber } from '../usage/source-input/usage-record-coercion'
import {
  ANTIGRAVITY_LONG_CONTEXT_THRESHOLD_TOKENS,
  normalizeAntigravityModelName
} from './antigravity-model-pricing'
import type { AntigravityUsageParsedEvent } from './types'

type TranscriptStepRecord = {
  step_index?: unknown
  source?: unknown
  type?: unknown
  created_at?: unknown
  model?: unknown
  input_tokens?: unknown
  cache_read_tokens?: unknown
  cache_write_tokens?: unknown
  cache_creation_tokens?: unknown
  output_tokens?: unknown
  thinking_output_tokens?: unknown
  thought_tokens?: unknown
}

function parseIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

/**
 * Fallback parser for Antigravity brain `transcript.jsonl` files when no conversation `.db`
 * produced measured usage for the same conversation ID.
 */
export async function parseAntigravityTranscriptFile(options: {
  filePath: string
  sessionId: string
  cwd: string | null
}): Promise<AntigravityUsageParsedEvent[]> {
  // Amended/retried steps share step_index; retain the last measured entry per step.
  const byStep = new Map<string, AntigravityUsageParsedEvent>()
  let anonymousIndex = 0

  for await (const { line } of readJsonlLinesFromOffset(options.filePath, 0)) {
    if (!line.includes('input_tokens') && !line.includes('output_tokens')) {
      continue
    }
    let parsed: TranscriptStepRecord
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Fields are validated individually below.
      parsed = JSON.parse(line) as TranscriptStepRecord
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') {
      continue
    }
    if (parsed.source !== 'MODEL' && parsed.type !== 'PLANNER_RESPONSE') {
      continue
    }
    const timestamp = parseIsoTimestamp(parsed.created_at)
    if (!timestamp) {
      continue
    }

    const uncachedInputTokens = ensureNumber(parsed.input_tokens)
    const cacheReadTokens = ensureNumber(parsed.cache_read_tokens)
    const cacheWriteTokens =
      ensureNumber(parsed.cache_write_tokens) || ensureNumber(parsed.cache_creation_tokens)
    const cachedInputTokens = cacheReadTokens + cacheWriteTokens
    const inputTokens = uncachedInputTokens + cachedInputTokens
    const outputTokens = ensureNumber(parsed.output_tokens)
    const reasoningOutputTokens = Math.min(
      outputTokens,
      ensureNumber(parsed.thinking_output_tokens) || ensureNumber(parsed.thought_tokens)
    )
    const totalTokens = inputTokens + outputTokens
    if (totalTokens <= 0) {
      continue
    }

    const rawModel =
      typeof parsed.model === 'string' ? normalizeAntigravityModelName(parsed.model) : ''
    const isLongContext = inputTokens > ANTIGRAVITY_LONG_CONTEXT_THRESHOLD_TOKENS
    const stepKey =
      typeof parsed.step_index === 'number' && Number.isFinite(parsed.step_index)
        ? `step:${parsed.step_index}`
        : `anon:${anonymousIndex++}`

    byStep.set(stepKey, {
      sessionId: options.sessionId,
      timestamp,
      model: rawModel || null,
      cwd: options.cwd,
      inputTokens,
      cachedInputTokens,
      cacheWriteInputTokens: cacheWriteTokens,
      outputTokens,
      reasoningOutputTokens,
      totalTokens,
      longContextInputTokens: isLongContext ? inputTokens : 0,
      longContextCachedInputTokens: isLongContext ? cachedInputTokens : 0,
      longContextCacheWriteInputTokens: isLongContext ? cacheWriteTokens : 0,
      longContextOutputTokens: isLongContext ? outputTokens : 0
    })
  }

  return [...byStep.values()]
}
