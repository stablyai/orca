import { extractString } from '#shared/text/trimmed-string'
import {
  buildCodexUsageEventKey,
  normalizeRawUsage,
  resolveCodexUsageDelta,
  type CodexUsageRawUsage
} from './codex-usage-token-delta'
import { LONG_CONTEXT_THRESHOLD_TOKENS, labelCodexModelForTier } from './codex-model-pricing'
import type { CodexUsageParsedEvent } from './types'

type CodexUsageRawRecord = {
  timestamp?: string
  type?: string
  payload?: Record<string, unknown>
}

export type CodexUsageParseContext = {
  sessionId: string
  rootSessionId: string | null
  sessionCwd: string | null
  currentCwd: string | null
  currentModel: string | null
  currentTurnId?: string | null
  currentServiceTier?: string | null
  previousTotals: CodexUsageRawUsage | null
  totalOnlyBaselinePending?: boolean
}

function extractModel(value: unknown): string | null {
  if (value == null || typeof value !== 'object') {
    return null
  }

  const record = value as Record<string, unknown>
  const direct = [extractString(record.model), extractString(record.model_name)].find(
    (candidate) => candidate !== null
  )
  if (direct) {
    return direct
  }

  if (record.info && typeof record.info === 'object') {
    const info = record.info as Record<string, unknown>
    const infoDirect = [extractString(info.model), extractString(info.model_name)].find(
      (candidate) => candidate !== null
    )
    if (infoDirect) {
      return infoDirect
    }
    if (info.metadata && typeof info.metadata === 'object') {
      const metadata = info.metadata as Record<string, unknown>
      const metadataModel = extractString(metadata.model)
      if (metadataModel) {
        return metadataModel
      }
    }
  }

  if (record.metadata && typeof record.metadata === 'object') {
    const metadata = record.metadata as Record<string, unknown>
    return extractString(metadata.model)
  }

  return null
}

/** Settings are a full snapshot: without a tier, Codex sends none and the standard price applies. */
function extractServiceTier(settings: unknown): string | null {
  return settings !== null && typeof settings === 'object' && 'service_tier' in settings
    ? extractString(settings.service_tier)
    : null
}

function readRootSessionId(meta: Record<string, unknown>): string | null {
  const rootSessionId = extractString(meta.session_id)
  const { source } = meta
  const isSubagent = typeof source === 'object' && source !== null && 'subagent' in source
  // Legacy subagent rollouts name themselves as the root, so theirs is unknown.
  return isSubagent && rootSessionId === extractString(meta.id) ? null : rootSessionId
}

function applySessionMeta(payload: Record<string, unknown>, context: CodexUsageParseContext): void {
  context.sessionId = extractString(payload.id) ?? context.sessionId
  context.rootSessionId = readRootSessionId(payload)
  context.sessionCwd = extractString(payload.cwd)
  if (!context.currentCwd && context.sessionCwd) {
    context.currentCwd = context.sessionCwd
  }
}

function applyTurnContext(payload: Record<string, unknown>, context: CodexUsageParseContext): void {
  context.currentTurnId = extractString(payload.turn_id)
  context.currentCwd = extractString(payload.cwd) ?? context.currentCwd ?? context.sessionCwd
  context.currentModel = extractModel(payload) ?? context.currentModel
}

/** Tokens used since the last count, which moves on with them; null when this count adds none. */
function takeUsageDelta(
  totalUsage: CodexUsageRawUsage | null,
  lastUsage: CodexUsageRawUsage | null,
  context: CodexUsageParseContext
): CodexUsageRawUsage | null {
  if (context.totalOnlyBaselinePending) {
    context.totalOnlyBaselinePending = false
    if (totalUsage && !lastUsage && !context.previousTotals) {
      context.previousTotals = totalUsage
      return null
    }
  }
  const resolved = resolveCodexUsageDelta(totalUsage, lastUsage, context.previousTotals)
  if (!resolved) {
    return null
  }
  if (resolved.kind === 'baseline') {
    context.previousTotals = resolved.nextTotals
    return null
  }
  const cachedInputTokens = Math.min(resolved.delta.cachedInputTokens, resolved.delta.inputTokens)
  const delta = {
    ...resolved.delta,
    cachedInputTokens,
    cacheWriteTokens: Math.min(
      resolved.delta.cacheWriteTokens,
      resolved.delta.inputTokens - cachedInputTokens
    )
  }
  if (
    delta.inputTokens === 0 &&
    delta.cachedInputTokens === 0 &&
    delta.outputTokens === 0 &&
    delta.reasoningOutputTokens === 0 &&
    delta.totalTokens === 0
  ) {
    return null
  }
  context.previousTotals = resolved.nextTotals
  return delta
}

function readTokenCount(
  payload: Record<string, unknown>,
  timestamp: string,
  context: CodexUsageParseContext
): CodexUsageParsedEvent | null {
  const info = payload.info
  if (info == null || typeof info !== 'object') {
    // Rate-limit updates legitimately emit token_count records with null info.
    return null
  }
  const record = info as Record<string, unknown>
  const totalUsage = normalizeRawUsage(record.total_token_usage)
  const lastUsage = normalizeRawUsage(record.last_token_usage)
  const delta = takeUsageDelta(totalUsage, lastUsage, context)
  if (!delta) {
    return null
  }
  // Price long context per request; total-only deltas may span several requests.
  const isLongContext = lastUsage !== null && delta.inputTokens > LONG_CONTEXT_THRESHOLD_TOKENS
  const model = extractModel(payload) ?? context.currentModel
  return {
    sessionId: context.sessionId,
    rootSessionId: context.rootSessionId,
    timestamp,
    eventKey: buildCodexUsageEventKey(
      // Fork copies rewrite timestamps but keep turn ids; last-only deltas need the timestamp to stay distinct.
      totalUsage && context.currentTurnId ? context.currentTurnId : timestamp,
      totalUsage,
      lastUsage
    ),
    cwd: context.currentCwd ?? context.sessionCwd,
    model: labelCodexModelForTier(model, context.currentServiceTier),
    hasInferredPricing: model === null,
    inputTokens: delta.inputTokens,
    cachedInputTokens: delta.cachedInputTokens,
    cacheWriteTokens: delta.cacheWriteTokens,
    outputTokens: delta.outputTokens,
    reasoningOutputTokens: delta.reasoningOutputTokens,
    totalTokens: delta.totalTokens,
    longContextInputTokens: isLongContext ? delta.inputTokens : 0,
    longContextCachedInputTokens: isLongContext ? delta.cachedInputTokens : 0,
    longContextCacheWriteTokens: isLongContext ? delta.cacheWriteTokens : 0,
    longContextOutputTokens: isLongContext ? delta.outputTokens : 0
  }
}

/** Reads one rollout line: a token count is an event, the other records only update `context`. */
export function parseCodexUsageRecord(
  line: string,
  context: CodexUsageParseContext,
  // Optional replay observer. Task boundaries must not change deduplication keys on old scans.
  receiptTurn?: (id: string | null) => void
): CodexUsageParsedEvent | null {
  // Skip large tool results, but keep escaped spellings of any ASCII record type.
  if (
    !/"(?:session_meta|turn_context|thread_settings_applied|token_count)"|\\u00/.test(line) &&
    (!receiptTurn || !/"(?:task_started|task_complete|turn_aborted)"/.test(line))
  ) {
    return null
  }
  let parsed: CodexUsageRawRecord
  try {
    parsed = JSON.parse(line) as CodexUsageRawRecord
  } catch {
    return null
  }
  const { type, payload, timestamp } = parsed
  if (!payload) {
    return null
  }
  if (type === 'session_meta') {
    applySessionMeta(payload, context)
    receiptTurn?.(null)
  } else if (type === 'turn_context') {
    applyTurnContext(payload, context)
    receiptTurn?.(context.currentTurnId ?? null)
  } else if (
    receiptTurn &&
    type === 'event_msg' &&
    (payload.type === 'task_complete' ||
      payload.type === 'turn_aborted' ||
      payload.type === 'task_started')
  ) {
    if (payload.type !== 'task_started' || payload.turn_id !== context.currentTurnId) {
      receiptTurn(null)
    }
  } else if (type === 'event_msg' && payload.type === 'thread_settings_applied') {
    // A fork writes its own snapshot after the copied history, so the latest one always applies.
    context.currentServiceTier = extractServiceTier(payload.thread_settings)
  } else if (type === 'event_msg' && payload.type === 'token_count' && timestamp) {
    return readTokenCount(payload, timestamp, context)
  }
  return null
}
