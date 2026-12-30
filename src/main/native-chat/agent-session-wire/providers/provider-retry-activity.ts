import type {
  AgentSessionTurnRetryActivity,
  AgentSessionTurnRetryKind,
  AgentSessionTurnRetryReason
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

const OVERLOADED_ERROR_CODES: ReadonlySet<string> = new Set(['overloaded', 'serveroverloaded'])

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
  reason?: AgentSessionTurnRetryReason
  rawMessage?: unknown
  serverOverloaded?: boolean
  connectionError?: boolean
  usageLimit?: AgentSessionTurnRetryActivity['usageLimit']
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
  rawMessage: string | undefined,
  serverOverloaded: boolean,
  connectionError: boolean
): AgentSessionTurnRetryKind {
  const code = error?.toLowerCase().replaceAll('-', '_') ?? ''
  if (status === 429 || RATE_LIMIT_ERROR_CODES.has(code)) {
    return 'rate_limited'
  }
  if (status === undefined && rawMessage && /\b429\b/.test(rawMessage)) {
    return 'rate_limited'
  }
  if (
    status === 503 ||
    status === 529 ||
    (status === undefined && (serverOverloaded || OVERLOADED_ERROR_CODES.has(code)))
  ) {
    return 'server_error'
  }
  if (status === undefined && connectionError) {
    return 'connection_error'
  }
  return 'temporary_error'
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
  const kind = classifyRetryKind(
    status,
    error,
    normalizedRawMessage ?? rawMessage,
    input.serverOverloaded === true,
    input.connectionError === true
  )
  const retry: AgentSessionTurnRetryActivity = {
    kind,
    ...(kind === 'temporary_error' && status !== undefined ? { httpStatus: status } : {}),
    ...(attempt !== undefined ? { attempt } : {}),
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
    ...(retryAt !== undefined ? { retryAt } : {}),
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
    ...(rawMessage !== undefined ? { rawMessage } : {}),
    ...(input.usageLimit ? { usageLimit: input.usageLimit } : {})
  }
  return {
    // Keep the legacy fallback free of a countdown so older clients never display a frozen timer.
    text: formatNativeChatRetryLabel(retry),
    retry
  }
}
