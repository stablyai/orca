import {
  type JsonRecord,
  record
} from '#shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-format'
import { isOmpWrittenRecord } from '../ai-vault/scanners/omp/session-scanner-omp-written-record'
import { ensureNumber } from '../usage/source-input/usage-record-coercion'
import { extractString } from '#shared/text/trimmed-string'
import type { PiUsageParsedEvent } from './types'

export type PiUsageParseContext = {
  sessionId: string
  cwd: string | null
  /** Assistant entries carry these too; changes only feed the fallback. */
  currentProvider: string | null
  currentModel: string | null
  /** OMP inherits PI_CODING_AGENT_DIR and writes its own records here; skip those logs. */
  isOmpLog: boolean
}

// Skip the message content (thinking, tool output) that carries no usage or attribution.
// `title` is OMP's: reading it is how a log OMP wrote into Pi's folder gets skipped.
const LINE_MARKERS = [
  '"type":"message"',
  '"type":"model_change"',
  '"type":"session"',
  '"type":"title"'
]

function lineMayMatter(line: string): boolean {
  return LINE_MARKERS.some((marker) => line.includes(marker))
}

function entryIso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  }
  if (typeof value === 'string') {
    const millis = Date.parse(value)
    return Number.isNaN(millis) ? null : new Date(millis).toISOString()
  }
  return null
}

/** Pi prices each response from its catalog; a missing total means the model had no price. */
function usageCostTotal(usage: JsonRecord): number | null {
  const total = record(usage.cost)?.total
  return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? total : null
}

function modelLabel(provider: string | null, model: string | null): string | null {
  if (!model) {
    return null
  }
  return provider ? `${provider}/${model}` : model
}

function applyContextRecord(entry: JsonRecord, context: PiUsageParseContext): void {
  if (isOmpWrittenRecord(entry)) {
    context.isOmpLog = true
    return
  }
  switch (entry.type) {
    case 'session':
      context.cwd = extractString(entry.cwd) ?? context.cwd
      context.sessionId = extractString(entry.id) ?? context.sessionId
      break
    case 'model_change':
      context.currentProvider = extractString(entry.provider) ?? context.currentProvider
      context.currentModel = extractString(entry.modelId) ?? context.currentModel
      break
    default:
      break
  }
}

function toUsageEvent(
  entry: JsonRecord,
  context: PiUsageParseContext
): PiUsageParsedEvent | null {
  if (entry.type !== 'message') {
    return null
  }
  const message = record(entry.message)
  if (message?.role !== 'assistant') {
    return null
  }
  const usage = record(message.usage)
  const timestamp = entryIso(entry.timestamp)
  if (!usage || !timestamp) {
    return null
  }
  // Pi reports input without cache reads or writes; Orca's input is cache-inclusive.
  const cacheRead = ensureNumber(usage.cacheRead)
  const cacheWrite = ensureNumber(usage.cacheWrite)
  const inputTokens = ensureNumber(usage.input) + cacheRead + cacheWrite
  const outputTokens = ensureNumber(usage.output)
  const reasoningOutputTokens = Math.min(ensureNumber(usage.reasoning), outputTokens)
  const totalTokens = ensureNumber(usage.totalTokens) || inputTokens + outputTokens
  if (totalTokens === 0) {
    return null
  }
  return {
    sessionId: context.sessionId,
    timestamp,
    // A forked session copies its parent's entries; this key lets one log claim them.
    eventKey: [timestamp, String(entry.id ?? ''), inputTokens, cacheRead, outputTokens].join(':'),
    model: modelLabel(
      extractString(message.provider) ?? context.currentProvider,
      extractString(message.model) ?? context.currentModel
    ),
    cwd: context.cwd,
    inputTokens,
    cachedInputTokens: Math.min(cacheRead, inputTokens),
    outputTokens,
    reasoningOutputTokens,
    totalTokens,
    estimatedCostUsd: usageCostTotal(usage)
  }
}

export function parsePiUsageLine(
  line: string,
  context: PiUsageParseContext
): PiUsageParsedEvent[] {
  if (!lineMayMatter(line)) {
    return []
  }
  let parsed: JsonRecord | undefined
  try {
    parsed = record(JSON.parse(line))
  } catch {
    return []
  }
  if (!parsed) {
    return []
  }
  applyContextRecord(parsed, context)
  if (context.isOmpLog) {
    return []
  }
  const event = toUsageEvent(parsed, context)
  return event ? [event] : []
}
