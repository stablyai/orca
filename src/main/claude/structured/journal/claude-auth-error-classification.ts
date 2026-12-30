import type { AgentTurnFailure } from '#shared/agent-status/lifecycle/main-agent-status'
import { claudeRecord, claudeText } from './claude-structured-item-translation'

const CLAUDE_API_ERROR_STATUS_PATTERNS = [
  /\bAPI Error:\s*(\d{3})\b/i,
  /\(HTTP\s+(\d{3})\)/i,
  /^\s*([45]\d{2})(?:\s|$)/
]

const NON_AUTH_UPSTREAM_ERROR_CODES = new Set([
  'api_error',
  'overloaded_error',
  'server_error',
  'service_unavailable',
  'internal_error',
  'bad_gateway',
  'gateway_timeout',
  'rate_limit_error',
  'timeout_error',
  'upstream_error'
])

const UPSTREAM_NON_AUTH_TEXT_PATTERNS = [
  /<!doctype\s+html\b|<html\b/i,
  /\ba web page, not an API reply\b/i,
  /\bservice\s+(?:is\s+)?temporarily\s+unavailable\b/i,
  /\b(?:bad gateway|gateway timeout|service unavailable|upstream (?:connect error|request timeout|error))\b/i
]

const LOCAL_NOT_LOGGED_IN_TEXT = /\bnot logged in\b/i
const FIRST_PARTY_SIGN_IN_API_ERRORS = new Set(['token_revoked', 'api_key_auth_disabled'])
const MAX_EMBEDDED_ERROR_JSON_BYTES = 16_384

export const GENERIC_ASSISTANT_AUTH_TEXT = /^(?:failed to authenticate\.?|authentication_failed)$/i

/** Claude CLI's typed first-party sign-in failures (including HTTP 403 revoked tokens / disabled org keys). */
export function isFirstPartySignInApiError(message: Record<string, unknown>): boolean {
  const apiError = claudeText(message.api_error) ?? claudeText(message.apiError)
  return apiError !== null && FIRST_PARTY_SIGN_IN_API_ERRORS.has(apiError)
}

function isHttpStatusCode(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
}

export function claudeMessageHttpStatus(
  message: Record<string, unknown>,
  text: string
): number | null {
  for (const candidate of [message.api_error_status, message.apiErrorStatus]) {
    if (isHttpStatusCode(candidate)) {
      return candidate
    }
  }
  for (const pattern of CLAUDE_API_ERROR_STATUS_PATTERNS) {
    const match = pattern.exec(text)
    if (match && isHttpStatusCode(Number(match[1]))) {
      return Number(match[1])
    }
  }
  return null
}

function extractFirstJsonObject(text: string): string | null {
  const start = text.indexOf('{')
  if (start === -1) {
    return null
  }
  const limit = Math.min(text.length, start + MAX_EMBEDDED_ERROR_JSON_BYTES)
  let depth = 0
  let inString = false
  for (let i = start; i < limit; i += 1) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\') {
        i += 1
      } else if (ch === '"') {
        inString = false
      }
    } else if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}' && --depth === 0) {
      return text.slice(start, i + 1)
    }
  }
  return null
}

function readEmbeddedErrorCode(text: string): string | null {
  const snippet = extractFirstJsonObject(text)
  if (!snippet) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(snippet)
    const root = claudeRecord(parsed)
    const error = claudeRecord(root?.error)
    const rootType = claudeText(root?.type)
    const code =
      claudeText(error?.code) ??
      claudeText(error?.type) ??
      claudeText(root?.code) ??
      (rootType !== 'error' ? rootType : null)
    return code ? code.trim().toLowerCase() : null
  } catch {
    return null
  }
}

export function isUpstreamNonAuthErrorText(text: string): boolean {
  if (!text) {
    return false
  }
  const code = readEmbeddedErrorCode(text)
  if (code !== null && NON_AUTH_UPSTREAM_ERROR_CODES.has(code)) {
    return true
  }
  return UPSTREAM_NON_AUTH_TEXT_PATTERNS.some((pattern) => pattern.test(text))
}

/** Claude labels HTTP 403 denials, custom-gateway 401s, and upstream non-auth 401 bodies as
 *  `authentication_failed`; only a first-party 401 or unstatused local login prompt earns sign-in guidance. */
export function claudeAuthFailureKind(
  message: Record<string, unknown>,
  text: string,
  externalAuth: boolean
): 'notSignedIn' | 'providerResponseFailed' {
  if (isFirstPartySignInApiError(message)) {
    return 'notSignedIn'
  }
  const status = claudeMessageHttpStatus(message, text)
  if (status !== null && status !== 401) {
    return 'providerResponseFailed'
  }
  const apiError = claudeText(message.api_error) ?? claudeText(message.apiError)
  const lower = (a: unknown, b: unknown) => (claudeText(a) ?? claudeText(b))?.trim().toLowerCase()
  const code = lower(message.api_error_code, message.apiErrorCode)
  const type = lower(message.api_error_type, message.apiErrorType)
  if (
    apiError === 'provider_credentials' ||
    (code && NON_AUTH_UPSTREAM_ERROR_CODES.has(code)) ||
    (type && NON_AUTH_UPSTREAM_ERROR_CODES.has(type)) ||
    isUpstreamNonAuthErrorText(text)
  ) {
    return 'providerResponseFailed'
  }
  if (externalAuth) {
    // An unstatused local no-credential notice (no request sent) still asks the user to sign in.
    if (status === null && (apiError === 'no_credential' || LOCAL_NOT_LOGGED_IN_TEXT.test(text))) {
      return 'notSignedIn'
    }
    return 'providerResponseFailed'
  }
  return 'notSignedIn'
}

const CLAUDE_TERMINAL_SIGN_OUT_LOCAL = new Set([
  'not logged in · please run /login',
  'login expired · please run /login',
  'oauth token revoked · please run /login',
  'login reached its time limit · please run /login'
])

const CLAUDE_TERMINAL_SIGN_OUT_API = new Set([
  'api error: 401 invalid authentication credentials',
  'api error: 401 oauth token has expired',
  'api error: 403 oauth token has been revoked',
  'api error: 403 oauth access token has been revoked',
  'api error: 403 account is no longer a member of the organization',
  'api error: 403 account is no longer a member of the organization associated with this token',
  'api error: 403 this organization has been disabled'
])

const CLAUDE_TERMINAL_POLICY_DENIAL =
  /^your organization has disabled api key authentication(?:\s\u00b7\s|$)/

/** Claude's own tag for a working login whose account has no plan Claude Code may use. */
export const CLAUDE_NO_SUBSCRIPTION_ERROR = 'oauth_org_not_allowed'

export function classifyClaudeTerminalAuthFailure(failure: AgentTurnFailure | undefined) {
  if (failure?.error === CLAUDE_NO_SUBSCRIPTION_ERROR) {
    return 'noSubscription'
  }
  if (failure?.error !== 'authentication_failed') {
    return null
  }
  const raw = failure.message ?? ''
  const norm = raw.trim().replace(/\s+/g, ' ').replace(/\.$/, '').toLowerCase()
  if (
    CLAUDE_TERMINAL_SIGN_OUT_LOCAL.has(norm) ||
    CLAUDE_TERMINAL_SIGN_OUT_API.has(norm.replace(/^please run \/login \u00b7 /, ''))
  ) {
    return 'signedOut'
  }
  if (isUpstreamNonAuthErrorText(raw)) {
    return 'upstream_error'
  }
  return claudeMessageHttpStatus({}, raw) === 403 || CLAUDE_TERMINAL_POLICY_DENIAL.test(norm)
    ? 'request_refused'
    : 'auth_unconfirmed'
}

export function claudeAssistantText(message: Record<string, unknown>): string {
  const content = claudeRecord(message.message)?.content
  return Array.isArray(content)
    ? content
        .flatMap((part) => {
          const value = claudeRecord(part)
          return value?.type === 'text' && typeof value.text === 'string' ? [value.text] : []
        })
        .join('\n')
    : ''
}

/** Only API-error results carry upstream error text in `result`; `error_during_execution` / aborted
 *  results carry CLI diagnostics in `errors[]` that must never become user-facing error text. */
export function isClaudeApiErrorResult(message: Record<string, unknown>): boolean {
  return (
    message.is_error === true &&
    message.subtype !== 'error_during_execution' &&
    message.terminal_reason !== 'aborted_streaming' &&
    message.terminal_reason !== 'aborted_tools'
  )
}

export function claudeResultErrorText(message: Record<string, unknown>): string {
  return isClaudeApiErrorResult(message) ? (claudeText(message.result)?.trim() ?? '') : ''
}
