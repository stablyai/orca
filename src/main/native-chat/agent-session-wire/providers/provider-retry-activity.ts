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

const SERVER_BUSY_ERROR_CODES: ReadonlySet<string> = new Set([
  'overloaded',
  'overloaded_error',
  'server_overloaded',
  'serveroverloaded',
  'server_busy',
  'serverbusy',
  'service_unavailable',
  'serviceunavailable',
  'flex_unavailable',
  'flexunavailable',
  'policy_capacity_unavailable',
  'policycapacityunavailable'
])

const CONNECTION_ERROR_CODES: ReadonlySet<string> = new Set([
  'httpconnectionfailed',
  'http_connection_failed',
  'responsestreamconnectionfailed',
  'response_stream_connection_failed',
  'responsestreamdisconnected',
  'response_stream_disconnected',
  'connection_error',
  'connectionerror',
  'apiconnectionerror',
  'api_connection_error',
  'apiconnectiontimeouterror',
  'api_connection_timeout_error',
  'network_error',
  'networkerror',
  'timeout',
  'request_timeout',
  'requesttimeout',
  'etimedout',
  'enotfound',
  'econnrefused',
  'econnreset',
  'ehostunreach',
  'enetunreach',
  'eai_again',
  'epipe',
  'socket_hang_up'
])

const RATE_LIMIT_MESSAGE_RE =
  /(?:\b(?:http|status(?:\s+code)?|error(?:\s+code)?)\s*[:=]?\s*429\b|\b429\s+too\s+many\s+requests\b)/i

const SERVER_BUSY_MESSAGE_RE =
  /(?:\b(?:http|status(?:\s+code)?|error(?:\s+code)?)\s*[:=]?\s*(?:503|529)\b|\b529\s+overloaded\b|\b503\s+service\s+unavailable\b|\boverloaded(?:_error)?\b)/i

const CONNECTION_ERROR_MESSAGE_RE =
  /\b(?:enotfound|econnrefused|econnreset|etimedout|eai_again|ehostunreach|enetunreach|epipe|fetch failed|timed?\s*out|timeout|dns|socket|disconnect(?:ed)?|reconnect(?:ing)?|can't reach|cannot reach|unable to reach|network|connection|transport error)\b/i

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
  noResponse?: boolean
}

export type ProviderRetryActivityResult = {
  text: string
  retry: AgentSessionTurnRetryActivity
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function httpStatusCode(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : undefined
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
  noResponse: boolean | undefined
): AgentSessionTurnRetryKind {
  const normalizedError = error?.toLowerCase().replaceAll('-', '_')
  if (
    status === 429 ||
    (normalizedError !== undefined && RATE_LIMIT_ERROR_CODES.has(normalizedError)) ||
    (status === undefined && rawMessage !== undefined && RATE_LIMIT_MESSAGE_RE.test(rawMessage))
  ) {
    return 'rate_limited'
  }
  if (
    status === 529 ||
    status === 503 ||
    (normalizedError !== undefined && SERVER_BUSY_ERROR_CODES.has(normalizedError)) ||
    (status === undefined && rawMessage !== undefined && SERVER_BUSY_MESSAGE_RE.test(rawMessage))
  ) {
    return 'server_busy'
  }
  if (status !== undefined) {
    return 'server_error'
  }
  if (
    noResponse === true ||
    !normalizedError ||
    normalizedError === 'unknown' ||
    normalizedError === 'other' ||
    CONNECTION_ERROR_CODES.has(normalizedError) ||
    (rawMessage !== undefined && CONNECTION_ERROR_MESSAGE_RE.test(rawMessage))
  ) {
    return 'connection_error'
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
  const status = httpStatusCode(input.status)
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
    input.noResponse === true
  )
  const retry: AgentSessionTurnRetryActivity = {
    kind,
    ...(kind === 'server_error' && status !== undefined ? { httpStatus: status } : {}),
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
