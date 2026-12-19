import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { stripTerminalControl } from '../../../../shared/terminal/protocol/escape/terminal-control-stripping'
import { redactString } from '../../../../shared/observability/redactor'
import { isProxyAuthenticationError } from '../../../network/system-proxy-pac-rules'
import {
  ANTIGRAVITY_SIGNED_OUT_REASON,
  antigravityUsageFailed,
  antigravityUsageUnavailable
} from './antigravity-usage-credential-gate'
import { readAntigravityErrorEnvelope } from './antigravity-usage-response'

export const ANTIGRAVITY_USAGE_FAILURE_REASONS: Partial<Record<UsageRateLimitFailureKind, string>> =
  {
    'rate-limited':
      'Antigravity usage is not available right now. The Antigravity API is rate-limiting this account.',
    'no-subscription':
      'Antigravity usage is not available. This account is signed in but not entitled to Antigravity quota.',
    server:
      'Antigravity usage is not available right now. The Antigravity API returned a server error.'
  }

export const ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON =
  'Antigravity usage is not available. This version of the Antigravity CLI answers `/usage` as a prompt instead of a command, so Quibo stopped asking rather than spend quota on it. Update `agy` and restart Quibo.'

export function antigravitySpawnFailureMessage(error: unknown): string {
  return `Antigravity usage is not available. The Antigravity CLI could not be started: ${error instanceof Error ? error.message : 'unknown error'}.`
}

const AGY_ERROR_PREFIX = 'AGY_ERROR:'

const SIGNED_OUT_PHRASES = [
  'not logged into antigravity',
  'not logged in',
  'not signed in',
  'not authenticated',
  'not-authenticated',
  'unauthenticated',
  'run agy login',
  'please sign in',
  'please log in',
  'sign in to antigravity',
  'no credentials',
  'authentication required'
] as const

const AGY_MESSAGE_MAX_LENGTH = 160
// Start at a boundary to avoid quadratic retries inside long, unbroken diagnostics.
const URL_USERINFO_PATTERN = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^/@?#\s]+@/gi
const EMAIL_PATTERN = /(^|[\s@])[^\s@]+@[^\s@]+\.[^\s@]+/g
const TOKEN_LIKE_PATTERN = /[\w-]{32,}/g

export const ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON =
  'Antigravity usage is not available. The OS system proxy uses a protocol (SOCKS4/QUIC) that `agy` does not support. Configure an HTTP, HTTPS, or SOCKS5 proxy under Settings → Advanced → Network.'

export const ANTIGRAVITY_CONFLICTING_SYSTEM_PROXY_REASON =
  'Antigravity usage is not available. The OS PAC proxy routes Antigravity’s quota and OAuth endpoints through different proxies, which `agy` cannot represent at once. Configure a single proxy under Settings → Advanced → Network.'

export const ANTIGRAVITY_PROXY_AUTH_REQUIRED_REASON =
  'Antigravity usage is not available. The network proxy requires authentication (HTTP 407). Configure proxy credentials under Settings → Advanced → Network.'

// `agy usage` prints this same prose for a revoked token and a transient refresh error (#65208).
const AMBIGUOUS_USAGE_SILENT_AUTH_PHRASE = 'please sign in to view account usage'

export const ANTIGRAVITY_SILENT_AUTH_UNVERIFIED_REASON =
  'Antigravity usage is not available right now. Could not verify Antigravity sign-in. Try refreshing again; if this keeps happening, run `agy` to sign in.'

export const ANTIGRAVITY_NO_QUOTA_REASON =
  'Antigravity usage is not available. agy reported no quota for this account.'

// `agy usage` (1.5.22+) exits 1 with this where `agy -p /usage` answers SUCCESS with empty groups.
const NO_QUOTA_SUMMARY_PHRASE = 'no quota summary is available for this account'

export type AntigravityUsageFailure = {
  failureKind: UsageRateLimitFailureKind
  /** Missing authentication requires sign-in guidance. */
  signedOut: boolean
  message?: string
}

type StructuredAgyError = { status?: unknown; error_code?: unknown }

function parseStructuredErrors(output: string): StructuredAgyError[] {
  const parsed: StructuredAgyError[] = []
  for (const line of output.split('\n')) {
    const index = line.indexOf(AGY_ERROR_PREFIX)
    if (index === -1) {
      continue
    }
    const payload = line.slice(index + AGY_ERROR_PREFIX.length).trim()
    if (!payload.startsWith('{')) {
      continue
    }
    try {
      const value: unknown = JSON.parse(payload)
      if (typeof value === 'object' && value !== null) {
        parsed.push(value)
      }
    } catch {
      continue
    }
  }
  return parsed
}

function classifyStructured(error: StructuredAgyError): AntigravityUsageFailure | null {
  const status = typeof error.status === 'string' ? error.status.toUpperCase() : ''
  const code = typeof error.error_code === 'number' ? error.error_code : null
  if (status === 'UNAUTHENTICATED' || code === 401) {
    return { failureKind: 'missing-credentials', signedOut: true }
  }
  if (status === 'PERMISSION_DENIED' || code === 403) {
    return { failureKind: 'no-subscription', signedOut: false }
  }
  if (status === 'RESOURCE_EXHAUSTED' || code === 429) {
    return { failureKind: 'rate-limited', signedOut: false }
  }
  if (code !== null && code >= 500 && code < 600) {
    return { failureKind: 'server', signedOut: false }
  }
  return null
}

// Structured errors outrank prose; an unknown diagnostic supplies no failure cause.
export function classifyAntigravityUsageFailure(output: string): AntigravityUsageFailure | null {
  for (const error of parseStructuredErrors(output)) {
    const classified = classifyStructured(error)
    if (classified) {
      return classified
    }
  }
  if (isProxyAuthenticationError(output)) {
    return {
      failureKind: 'network',
      signedOut: false,
      message: ANTIGRAVITY_PROXY_AUTH_REQUIRED_REASON
    }
  }
  const lowered = output.toLowerCase()
  if (lowered.includes(AMBIGUOUS_USAGE_SILENT_AUTH_PHRASE)) {
    return {
      failureKind: 'usage-unavailable',
      signedOut: false,
      message: ANTIGRAVITY_SILENT_AUTH_UNVERIFIED_REASON
    }
  }
  if (SIGNED_OUT_PHRASES.some((phrase) => lowered.includes(phrase))) {
    return { failureKind: 'missing-credentials', signedOut: true }
  }
  return null
}

// agy 1.4.2 prints this after opening a browser OAuth page, then waits up to 60 s for it.
export function stderrShowsInteractiveSignIn(stderr: string): boolean {
  return stderr.includes('Authentication required. Please visit the URL')
}

/** One bounded line of agy's error text, safe to show in the status bar. */
export function formatAgyErrorForDisplay(text: string): string | null {
  const line = redactString(stripTerminalControl(text))
    .replace(/\s+/g, ' ')
    .trim()
    .replace(URL_USERINFO_PATTERN, '$1[redacted]@')
    .replace(EMAIL_PATTERN, '$1[email]')
    .replace(TOKEN_LIKE_PATTERN, '[redacted]')
  if (!line) {
    return null
  }
  const chars = Array.from(line)
  if (chars.length <= AGY_MESSAGE_MAX_LENGTH) {
    return line
  }
  const kept = chars.slice(0, AGY_MESSAGE_MAX_LENGTH - 1).join('')
  return `${kept.trimEnd()}…`
}

/** Map a non-reading agy /usage exit into an actionable ProviderRateLimits status. */
export function buildMissingAntigravityReadingResult(
  result: { code: number | null; stdout: string; stderr: string },
  timestamp: number
): ProviderRateLimits {
  const output = `${result.stdout}\n${result.stderr}`
  const failure = classifyAntigravityUsageFailure(output)
  if (failure?.signedOut) {
    return antigravityUsageUnavailable(
      ANTIGRAVITY_SIGNED_OUT_REASON,
      failure.failureKind,
      timestamp
    )
  }
  if (failure) {
    return antigravityUsageFailed(
      failure.message ??
        ANTIGRAVITY_USAGE_FAILURE_REASONS[failure.failureKind] ??
        'Antigravity usage is not available. The CLI could not read this account’s quota.',
      failure.failureKind,
      timestamp
    )
  }
  if (output.toLowerCase().includes(NO_QUOTA_SUMMARY_PHRASE)) {
    return antigravityUsageUnavailable(ANTIGRAVITY_NO_QUOTA_REASON, 'usage-unavailable', timestamp)
  }
  const envelopeError = formatAgyErrorForDisplay(readAntigravityErrorEnvelope(result.stdout) ?? '')
  if (envelopeError) {
    return antigravityUsageFailed(
      `Antigravity usage is not available. agy reported: ${envelopeError}`,
      'parse',
      timestamp
    )
  }
  // runProcess returns nonzero exit as data; classify signed-out first and preserve sanitized stderr tail + exit code.
  const exitDetail = result.code === 0 || result.code === null ? '' : ` (exit ${result.code})`
  const lastStderrLine =
    result.code !== 0 && result.code !== null
      ? result.stderr.split(/\r?\n/).findLast((entry) => entry.trim().length > 0)
      : undefined
  const stderrDetail = lastStderrLine ? formatAgyErrorForDisplay(lastStderrLine) : null
  if (stderrDetail) {
    return antigravityUsageFailed(
      `Antigravity usage is not available. agy reported${exitDetail}: ${stderrDetail}`,
      'parse',
      timestamp
    )
  }
  return antigravityUsageFailed(
    `Antigravity usage is not available. The Antigravity CLI did not report a quota${exitDetail}.`,
    'parse',
    timestamp
  )
}
