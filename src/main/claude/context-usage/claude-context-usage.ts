import {
  MAX_CONTEXT_MODEL_ID_CHARS,
  type AgentSessionContextReport,
  type AgentSessionContextLastRequest,
  type AgentSessionTokenUsage
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { claudeContextCategories } from './claude-context-categories'
import type { ClaudeStreamJsonConnection } from '../claude-stream-json-connection'
import type { ClaudeJournalTranslator } from '../structured/journal/claude-journal-translator-contract'
import { baseModelId } from '../../../shared/agent-session/options/model-catalog/model-id-label'
import { isRecord } from '#shared/validation/record'

export const CLAUDE_CONTEXT_USAGE_TIMEOUT_MS = 5_000

/** Null targets the newest journal turn when no turn was open at request time. */
export type ClaudeContextReportTarget = AgentJournalItemIdentity | null

/** `askedAt` returns with the answer to `recordReport`. */
export type ClaudeContextReportListener = (
  target: ClaudeContextReportTarget,
  askedAt: number
) => void

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function positiveCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** Synthetic responses report zero usage and cannot size the context. */
export function claudeTokenUsage(value: unknown): AgentSessionTokenUsage | null {
  if (!isRecord(value)) {
    return null
  }
  const usage = {
    inputTokens: positiveCount(value.input_tokens),
    cacheCreationInputTokens: positiveCount(value.cache_creation_input_tokens),
    cacheReadInputTokens: positiveCount(value.cache_read_input_tokens),
    outputTokens: positiveCount(value.output_tokens)
  }
  const total =
    usage.inputTokens +
    usage.cacheCreationInputTokens +
    usage.cacheReadInputTokens +
    usage.outputTokens
  return total > 0 ? usage : null
}

function modelId(value: unknown): string | null {
  const model = typeof value === 'string' ? value.trim() : ''
  return model.length > 0 && model.length <= MAX_CONTEXT_MODEL_ID_CHARS ? model : null
}

export function claudeContextWindowHint(model: string): number | null {
  // Bare names vary by provider and plan mode; only an explicit [1m] gives a reliable hint.
  if (!/\[1m\]$/iu.test(model.trim())) {
    return null
  }
  return 1_000_000
}

export type ClaudeMainThreadModel = { initModel: string | null; responseModel: string | null }

export function claudeMatchingInitModel({
  initModel,
  responseModel
}: ClaudeMainThreadModel): string | null {
  if (initModel === null || responseModel === null) {
    return initModel
  }
  // Under opusplan, init can name the resting model while Opus answers.
  if (baseModelId(initModel) !== baseModelId(responseModel)) {
    return null
  }
  return initModel
}

/** Per-model usage includes subagents and side calls; select the main thread's window. */
export function claudeContextWindowFromResult(
  message: Record<string, unknown>,
  main: ClaudeMainThreadModel = { initModel: null, responseModel: null }
): number | null {
  if (!isRecord(message.modelUsage)) {
    return null
  }
  const entries = Object.entries(message.modelUsage).flatMap(([key, usage]) => {
    const window = isRecord(usage) ? positiveCount(usage.contextWindow) : 0
    if (!isRecord(usage) || window === 0 || modelId(key) !== key) {
      return []
    }
    const canonicalModel = modelId(usage.canonicalModel)
    const bases = [key, ...(canonicalModel ? [canonicalModel] : [])].map(baseModelId)
    return [{ key, window, bases }]
  })
  const initModel = claudeMatchingInitModel(main)
  const names = [main.responseModel ?? initModel].flatMap((model) =>
    model ? [baseModelId(model)] : []
  )
  // Fall back to the largest window when no named entry matches.
  let pool = entries
  const named = entries.filter((entry) => entry.bases.some((base) => names.includes(base)))
  if (named.length > 0) {
    pool = named
  }
  // Responses omit [1m]; prefer the exact init key to distinguish windows of the same model.
  const exact = entries.filter((entry) => entry.key === initModel)
  if (exact.length > 0) {
    pool = exact
  }
  return pool.reduce<number | null>(
    (best, entry) => (best === null || entry.window > best ? entry.window : best),
    null
  )
}

export function claudeContextResetKind(
  message: Record<string, unknown>
): 'compaction' | 'conversation' | null {
  if (message.type === 'system' && message.subtype === 'compact_boundary') {
    return 'compaction'
  }
  return message.type === 'conversation_reset' ? 'conversation' : null
}

export type ClaudeContextReport = AgentSessionContextReport & {
  apiUsage?: AgentSessionContextLastRequest
}

export function claudeRequestSplit(
  raw: unknown,
  usage: AgentSessionTokenUsage,
  capturedAt: number
): AgentSessionContextLastRequest {
  const freshInputTokens = usage.inputTokens + usage.cacheCreationInputTokens
  if (
    !isRecord(raw) ||
    count(raw.cache_read_input_tokens) === null ||
    freshInputTokens + usage.cacheReadInputTokens === 0
  ) {
    return { kind: 'unknown', capturedAt }
  }
  return {
    kind: 'measured',
    cacheReadTokens: usage.cacheReadInputTokens,
    freshInputTokens,
    capturedAt
  }
}

export function claudeContextReportFromControl(
  value: unknown,
  capturedAt: number
): ClaudeContextReport | null {
  if (!isRecord(value)) {
    return null
  }
  const model = modelId(value.model)
  const usedTokens = count(value.totalTokens)
  const windowTokens = count(value.rawMaxTokens) || count(value.maxTokens)
  if (!model || usedTokens === null || !windowTokens) {
    return null
  }
  const apiUsage = claudeTokenUsage(value.apiUsage)
  const autoCompactAtTokens =
    value.isAutoCompactEnabled === true ? count(value.autoCompactThreshold) : null
  return {
    model,
    usedTokens,
    windowTokens,
    percentage: count(value.percentage) ?? Math.round((usedTokens / windowTokens) * 100),
    ...(autoCompactAtTokens !== null ? { autoCompactAtTokens } : {}),
    categories: claudeContextCategories(value),
    ...(apiUsage ? { apiUsage: claudeRequestSplit(value.apiUsage, apiUsage, capturedAt) } : {}),
    capturedAt
  }
}

export type ClaudeContextUsageCaptureOptions = {
  now?: () => number
  timeoutMs?: number
}

export type ClaudeContextUsageReader = Pick<ClaudeStreamJsonConnection, 'getContextUsage'>

export type ClaudeContextUsageTarget = Pick<
  ClaudeJournalTranslator,
  'subscribeContextUsageRequests' | 'recordContextReport'
>

/** Newer requests discard old answers; the translator decides whether a late answer still replaces usage. */
export function bindClaudeContextUsageCapture(
  connection: ClaudeContextUsageReader,
  translator: ClaudeContextUsageTarget | null,
  options: ClaudeContextUsageCaptureOptions
): (() => void) | undefined {
  if (!translator) {
    return undefined
  }
  let bound = true
  let requests = 0
  const unsubscribe = translator.subscribeContextUsageRequests((target, askedAt) => {
    const request = ++requests
    void connection
      .getContextUsage({ timeoutMs: options.timeoutMs ?? CLAUDE_CONTEXT_USAGE_TIMEOUT_MS })
      .then(
        (answer) => {
          if (!bound || request !== requests) {
            return
          }
          const report = claudeContextReportFromControl(answer, options.now?.() ?? Date.now())
          if (!report) {
            return
          }
          translator.recordContextReport(target, report, askedAt)
        },
        () => {}
      )
  })
  return () => {
    bound = false
    unsubscribe()
  }
}
