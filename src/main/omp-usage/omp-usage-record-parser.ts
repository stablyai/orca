import {
  type JsonRecord,
  record
} from '../../shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-format'
import { ensureNumber } from '../usage/source-input/usage-record-coercion'
import { extractString } from '../../shared/text/trimmed-string'
import { isOmpWrittenRecord } from '../ai-vault/scanners/omp/session-scanner-omp-written-record'
import type { OmpUsageParsedEvent } from './types'

export type OmpUsageParseContext = {
  sessionId: string
  cwd: string | null
  /** Starts false only where Pi writes too; an OMP-only record anywhere in the log settles it. */
  isOmpLog: boolean
}

// Skip large tool payloads; only these entries carry usage or workspace context.
const LINE_MARKERS = ['"usage"', '"type":"session"']
// Fields isOmpWrittenRecord reads; needed only until a log is known to be OMP's.
const UNSETTLED_LINE_MARKERS = [...LINE_MARKERS, '"title"', '"runtime"', '"model_change"']

function tokenCount(value: unknown): number {
  return Math.max(0, ensureNumber(value))
}

function isoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : new Date(time).toISOString()
}

function recordedCost(usage: JsonRecord): number | null {
  const total = record(usage.cost)?.total
  return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : null
}

/** Assistant turns and side-model calls (titles, labels, auto-thinking) both bill tokens. */
function usageSource(entry: JsonRecord): { usage: JsonRecord; model: unknown } | null {
  if (entry.type === 'message') {
    const message = record(entry.message)
    const usage = record(message?.usage)
    return message?.role === 'assistant' && usage ? { usage, model: message.model } : null
  }
  if (entry.type === 'model_usage') {
    const usage = record(entry.usage)
    return usage ? { usage, model: entry.model } : null
  }
  return null
}

function toUsageEvent(
  entry: JsonRecord,
  context: OmpUsageParseContext
): OmpUsageParsedEvent | null {
  const source = usageSource(entry)
  const timestamp = isoTimestamp(entry.timestamp)
  if (!source || !timestamp) {
    return null
  }
  const { usage } = source
  // OMP reports uncached input apart from cache reads/writes; Orca's input includes both buckets.
  const uncachedInputTokens = tokenCount(usage.input)
  const cacheReadTokens = tokenCount(usage.cacheRead)
  const cacheWriteInputTokens = tokenCount(usage.cacheWrite)
  const outputTokens = tokenCount(usage.output)
  const cachedInputTokens = cacheReadTokens + cacheWriteInputTokens
  const inputTokens = uncachedInputTokens + cachedInputTokens
  const totalTokens = inputTokens + outputTokens
  if (totalTokens === 0) {
    return null
  }
  const model = extractString(source.model)
  const estimatedCostUsd = recordedCost(usage)
  return {
    sessionId: context.sessionId,
    timestamp,
    // Content keys deduplicate fork copies even when entry IDs change; model and cost keep distinct calls apart.
    eventKey: [
      timestamp,
      uncachedInputTokens,
      cacheReadTokens,
      cacheWriteInputTokens,
      outputTokens,
      model ?? '',
      estimatedCostUsd ?? ''
    ].join(':'),
    model,
    cwd: context.cwd,
    estimatedCostUsd,
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    outputTokens,
    // Reasoning is a subset of output; clamp malformed records.
    reasoningOutputTokens: Math.min(tokenCount(usage.reasoningTokens), outputTokens),
    totalTokens
  }
}

export function parseOmpUsageLine(
  line: string,
  context: OmpUsageParseContext
): OmpUsageParsedEvent | null {
  const markers = context.isOmpLog ? LINE_MARKERS : UNSETTLED_LINE_MARKERS
  if (!markers.some((marker) => line.includes(marker))) {
    return null
  }
  let entry: JsonRecord | undefined
  try {
    entry = record(JSON.parse(line))
  } catch {
    return null
  }
  if (!entry) {
    return null
  }
  context.isOmpLog ||= isOmpWrittenRecord(entry)
  if (entry.type === 'session') {
    context.cwd = extractString(entry.cwd) ?? context.cwd
    return null
  }
  return toUsageEvent(entry, context)
}
