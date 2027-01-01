import {
  type JsonRecord,
  record
} from '#shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-format'
import { extractString } from '#shared/text/trimmed-string'
import { ensureNumber } from '../usage/source-input/usage-record-coercion'
import type { AntigravityUsageParsedEvent } from './types'

const TERMINAL_STATUSES = new Set(['DONE', 'CANCELED', 'ERROR'])

export function parseAntigravityUsageLine(
  line: string,
  conversationId: string,
  cwd: string | null
): AntigravityUsageParsedEvent | null {
  if (!line.includes('"PLANNER_RESPONSE"')) {
    return null
  }
  let entry: JsonRecord | undefined
  try {
    entry = record(JSON.parse(line))
  } catch {
    return null
  }
  if (!entry || entry.type !== 'PLANNER_RESPONSE') {
    return null
  }
  const status = extractString(entry.status)
  if (!status || !TERMINAL_STATUSES.has(status)) {
    return null
  }
  const stepIndex = entry.step_index
  if (typeof stepIndex !== 'number' || !Number.isInteger(stepIndex) || stepIndex < 0) {
    return null
  }
  const createdAt = extractString(entry.created_at)
  if (!createdAt || !Number.isFinite(Date.parse(createdAt))) {
    return null
  }

  // Antigravity reports uncached input_tokens separately from cache_read_tokens.
  const inputTokens = Math.max(0, ensureNumber(entry.input_tokens))
  const cachedInputTokens = Math.max(0, ensureNumber(entry.cache_read_tokens))
  const outputTokens = Math.max(0, ensureNumber(entry.output_tokens))
  const totalTokens = inputTokens + cachedInputTokens + outputTokens
  if (totalTokens === 0) {
    return null
  }

  return {
    sessionId: conversationId,
    timestamp: createdAt,
    eventKey: `${conversationId}:${stepIndex}`,
    model: extractString(entry.model),
    cwd,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens: 0,
    totalTokens
  }
}
