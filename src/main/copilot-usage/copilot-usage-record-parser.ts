import { asRecord } from '../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { isCopilotSubagentRecord } from '../ai-vault/parsing/copilot-subagent-records'
import { ensureNumber } from '../usage/source-input/usage-record-coercion'
import { extractString } from '../../shared/text/trimmed-string'
import type { CopilotUsageParsedEvent } from './types'

type TokenCounts = Pick<
  CopilotUsageParsedEvent,
  'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'reasoningOutputTokens' | 'totalTokens'
>

// Skip prompt, tool and response lines without parsing them; only these carry usage or context.
const LINE_MARKERS = [
  '"session.start"',
  '"session.model_change"',
  '"session.usage_record"',
  '"session.shutdown"'
]

function tokenCounts(usage: Record<string, unknown> | null): TokenCounts {
  // Copilot's inputTokens include cache reads and writes; outputTokens include reasoning.
  const inputTokens = ensureNumber(usage?.inputTokens)
  const outputTokens = ensureNumber(usage?.outputTokens)
  return {
    inputTokens,
    cachedInputTokens: Math.min(ensureNumber(usage?.cacheReadTokens), inputTokens),
    outputTokens,
    reasoningOutputTokens: Math.min(ensureNumber(usage?.reasoningTokens), outputTokens),
    totalTokens: inputTokens + outputTokens
  }
}

function subtractCounts(current: TokenCounts, previous: TokenCounts | undefined): TokenCounts {
  if (!previous) {
    return current
  }
  const minus = (key: keyof TokenCounts): number => Math.max(current[key] - previous[key], 0)
  const inputTokens = minus('inputTokens')
  const outputTokens = minus('outputTokens')
  return {
    inputTokens,
    cachedInputTokens: Math.min(minus('cachedInputTokens'), inputTokens),
    outputTokens,
    reasoningOutputTokens: Math.min(minus('reasoningOutputTokens'), outputTokens),
    totalTokens: inputTokens + outputTokens
  }
}

/** Reads one Copilot CLI events.jsonl; feed it every line, then call finish(). */
export function createCopilotUsageLogParser(fallbackSessionId: string): {
  consumeLine: (line: string) => void
  finish: () => CopilotUsageParsedEvent[]
} {
  let sessionId = fallbackSessionId
  let cwd: string | null = null
  let currentModel: string | null = null
  const usageRecords: Omit<CopilotUsageParsedEvent, 'sessionId' | 'cwd'>[] = []
  const seenUsageIds = new Set<string>()
  const shutdownEvents: Omit<CopilotUsageParsedEvent, 'sessionId' | 'cwd'>[] = []
  // A session resumed on a newer CLI keeps its older runs' shutdown totals; later runs have records.
  let sawUsageRecord = false
  // Latest cumulative total per model; a later cumulative shutdown repeats it.
  let cumulativeBaseline: Map<string, TokenCounts> | undefined

  const consumeShutdown = (timestamp: string, data: Record<string, unknown>): void => {
    const metrics = asRecord(data.modelMetrics)
    if (!metrics) {
      return
    }
    // Same rule as History's session total: accountingSnapshot marks totals restored on resume.
    const cumulative = asRecord(data.accountingSnapshot) !== null
    const runTotals = new Map<string, TokenCounts>()
    for (const [model, metric] of Object.entries(metrics)) {
      runTotals.set(model, tokenCounts(asRecord(asRecord(metric)?.usage)))
    }
    let runTokens = 0
    for (const [model, totals] of runTotals) {
      const counts =
        cumulative && cumulativeBaseline
          ? subtractCounts(totals, cumulativeBaseline.get(model))
          : totals
      runTokens += totals.totalTokens
      if (counts.totalTokens > 0 && !sawUsageRecord) {
        shutdownEvents.push({ timestamp, model, ...counts })
      }
    }
    if (cumulative) {
      // A model missing from one snapshot keeps its baseline for when it reappears.
      cumulativeBaseline = new Map([...(cumulativeBaseline ?? []), ...runTotals])
    } else if (runTokens > 0) {
      cumulativeBaseline = undefined
    }
  }

  const consumeLine = (line: string): void => {
    if (!LINE_MARKERS.some((marker) => line.includes(marker))) {
      return
    }
    const record = parseJsonObject(line)
    const data = asRecord(record?.data)
    const timestamp = extractString(record?.timestamp)
    if (!record || !data) {
      return
    }
    switch (record.type) {
      case 'session.start': {
        sessionId = extractString(data.sessionId) ?? sessionId
        const context = asRecord(data.context)
        cwd ??= extractString(context?.cwd) ?? extractString(context?.gitRoot)
        return
      }
      case 'session.model_change':
        currentModel = extractString(data.newModel) ?? currentModel
        return
      case 'session.usage_record': {
        sawUsageRecord = true
        const usage = asRecord(data.usage)
        const counts = tokenCounts(usage)
        const usageId = extractString(asRecord(usage?.accounting)?.usageId)
        if (!timestamp || counts.totalTokens === 0 || (usageId && seenUsageIds.has(usageId))) {
          return
        }
        if (usageId) {
          seenUsageIds.add(usageId)
        }
        usageRecords.push({
          timestamp,
          model: extractString(usage?.model) ?? currentModel,
          ...counts
        })
        return
      }
      case 'session.shutdown':
        // A subagent's own shutdown would repeat usage the parent session already reports.
        if (timestamp && !isCopilotSubagentRecord(record, data)) {
          consumeShutdown(timestamp, data)
        }
        break
      default:
        break
    }
  }

  return {
    consumeLine,
    // Shutdown totals count only runs before the first per-call record; records cover the rest.
    finish: () =>
      [...shutdownEvents, ...usageRecords].map((event) => ({
        ...event,
        sessionId,
        cwd
      }))
  }
}
