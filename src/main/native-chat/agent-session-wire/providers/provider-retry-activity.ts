import {
  readCodexErrorAdditionalDetails,
  readCodexErrorInfo,
  readCodexErrorMessage,
  readCodexErrorWillRetry
} from '../../../codex/app-server/codex-structured-thread-facts'
import type {
  AgentSessionTurnRetryActivity,
  AgentSessionTurnRetryKind
} from '../../../../shared/agent-session/agent-session-wire'
import { formatNativeChatRetryLabel } from '../../../../shared/native-chat/transcript/turns/native-chat-retry-status'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'

const MAX_RETRY_RAW_MESSAGE_CHARS = 280

const RATE_LIMIT_ERROR_CODES: ReadonlySet<string> = new Set([
  'rate_limit',
  'rate_limit_exceeded',
  'ratelimitexceeded',
  'too_many_requests',
  'toomanyrequests'
])

const HTTP_RETRY_STATUS_REASONS: Readonly<Record<number, string>> = {
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
  529: 'Overloaded'
}

export type ProviderRetryActivityInput = {
  status?: unknown
  error?: unknown
  attempt?: unknown
  maxAttempts?: unknown
  delayMs?: unknown
  observedAt?: number
  rawMessage?: unknown
}

export type ProviderRetryActivityResult = {
  text: string
  retry: AgentSessionTurnRetryActivity
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const normalized = value.replace(/\s+/g, ' ').trim()
  return normalized.length > 0 ? normalized : undefined
}

function boundRawMessage(value: string): string {
  if (value.length <= MAX_RETRY_RAW_MESSAGE_CHARS) {
    return value
  }
  return `${sliceAtCodeUnitLimit(value, MAX_RETRY_RAW_MESSAGE_CHARS - 1).trimEnd()}…`
}

function resolveRawMessage(
  rawMessage: string | undefined,
  status: number | undefined,
  error: string | undefined
): string | undefined {
  if (rawMessage) {
    return boundRawMessage(rawMessage)
  }
  if (status !== undefined) {
    const reason = HTTP_RETRY_STATUS_REASONS[status]
    if (reason) {
      return `${status} ${reason}`
    }
    return error ? `${status} ${error}` : `HTTP ${status}`
  }
  return error ? boundRawMessage(error) : undefined
}

function classifyRetryKind(
  status: number | undefined,
  error: string | undefined,
  rawMessage: string | undefined
): AgentSessionTurnRetryKind {
  if (status === 429) {
    return 'rate_limited'
  }
  if (error && RATE_LIMIT_ERROR_CODES.has(error.toLowerCase().replaceAll('-', '_'))) {
    return 'rate_limited'
  }
  if (status === undefined && rawMessage && /\b429\b/.test(rawMessage)) {
    return 'rate_limited'
  }
  return 'server_error'
}

/** Extract `attempt/maxAttempts` from Codex's `Reconnecting... n/m` status shape. */
export function parseRetryAttemptRatio(
  text: string | null | undefined
): { attempt: number; maxAttempts: number } | null {
  if (!text) {
    return null
  }
  const match = /^\s*reconnecting(?:\.{3}|\u2026)\s+(\d+)\s*\/\s*(\d+)\s*$/i.exec(text)
  if (!match) {
    return null
  }
  const attempt = Number(match[1])
  const maxAttempts = Number(match[2])
  return Number.isInteger(attempt) &&
    attempt > 0 &&
    Number.isInteger(maxAttempts) &&
    maxAttempts >= attempt
    ? { attempt, maxAttempts }
    : null
}

/** Shared retry-to-turn-activity mapper used by Codex and Claude frames alike. */
export function mapProviderRetryTurnActivity(
  input: ProviderRetryActivityInput
): ProviderRetryActivityResult {
  const status = positiveInteger(input.status)
  const error = trimmedString(input.error)
  const attempt = positiveInteger(input.attempt)
  const max = positiveInteger(input.maxAttempts)
  const maxAttempts = attempt !== undefined && max !== undefined && max >= attempt ? max : undefined
  const delayMs =
    typeof input.delayMs === 'number' && Number.isFinite(input.delayMs) && input.delayMs > 0
      ? input.delayMs
      : undefined
  const now = input.observedAt ?? Date.now()
  const retryAt = delayMs !== undefined ? Math.round(now + delayMs) : undefined
  const normalizedRawMessage = trimmedString(input.rawMessage)
  const rawMessage = resolveRawMessage(normalizedRawMessage, status, error)
  const kind = classifyRetryKind(status, error, normalizedRawMessage ?? rawMessage)
  const retry: AgentSessionTurnRetryActivity = {
    kind,
    ...(attempt !== undefined ? { attempt } : {}),
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
    ...(retryAt !== undefined ? { retryAt } : {}),
    ...(rawMessage !== undefined ? { rawMessage } : {})
  }
  return {
    // Keep the legacy fallback free of a countdown so older clients never display a frozen timer.
    text: formatNativeChatRetryLabel(retry),
    retry
  }
}

export function codexRetryActivity(
  payload: unknown,
  observedAt?: number
): ProviderRetryActivityResult | null {
  if (!readCodexErrorWillRetry(payload)) {
    return null
  }
  const message = readCodexErrorMessage(payload)
  const additionalDetails = readCodexErrorAdditionalDetails(payload)
  const info = readCodexErrorInfo(payload)
  const hasStatus =
    typeof info?.status === 'number' && Number.isInteger(info.status) && info.status > 0
  const attempts = parseRetryAttemptRatio(message)
  return mapProviderRetryTurnActivity({
    status: info?.status,
    error: info?.error,
    attempt: attempts?.attempt,
    maxAttempts: attempts?.maxAttempts,
    observedAt,
    rawMessage: additionalDetails ?? (hasStatus ? undefined : message)
  })
}

const CODEX_MODEL_STARTS = new Set([
  'agentMessage',
  'reasoning',
  'plan',
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'collabAgentToolCall',
  'webSearch',
  'imageView',
  'imageGeneration',
  'sleep'
])

export function isCodexModelActivity(method: string, type: string | null, delta: unknown): boolean {
  if (method === 'item/started') {
    return type !== null && CODEX_MODEL_STARTS.has(type)
  }
  return (
    (method === 'item/agentMessage/delta' ||
      method === 'item/plan/delta' ||
      method === 'item/reasoning/textDelta' ||
      method === 'item/reasoning/summaryTextDelta') &&
    typeof delta === 'string' &&
    delta.trim().length > 0
  )
}
