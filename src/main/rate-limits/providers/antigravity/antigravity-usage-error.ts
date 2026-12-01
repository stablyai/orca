import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { stripTerminalControl } from '../../../../shared/terminal/protocol/escape/terminal-control-stripping'
import { redactString } from '../../../../shared/observability/redactor'
import {
  AcpAgentError,
  AcpAgentExitedError,
  AcpAuthRequiredError,
  AcpRequestTimeoutError
} from '../../../acp/transport/acp-errors'
import { AgentModelCatalogProbeError } from '../../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { providerExecutableMissing } from '../../../provider-process/provider-executable-missing'
import { markHostAntigravityAcpQuotaUnadvertised } from './antigravity-usage-host-program'

const AGY_ERROR_PREFIX = 'AGY_ERROR:'
const ACP_AUTH_REQUIRED_CODE = -32000
const ACP_METHOD_NOT_FOUND_CODE = -32601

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

const FAILURE_REASONS: Partial<Record<UsageRateLimitFailureKind, string>> = {
  'rate-limited':
    'Antigravity usage is not available right now. The Antigravity API is rate-limiting this account.',
  'no-subscription':
    'Antigravity usage is not available. This account is signed in but not entitled to Antigravity quota.',
  server:
    'Antigravity usage is not available right now. The Antigravity API returned a server error.'
}

export const UNSUPPORTED_ACP_QUOTA_REASON =
  'Antigravity usage is not available. This version of the Antigravity CLI does not expose quota over ACP yet. Update `agy` to a release with ACP quota support.'

const AGY_MESSAGE_MAX_LENGTH = 160
// Start at a boundary to avoid quadratic retries inside long, unbroken diagnostics.
const EMAIL_PATTERN = /(^|[\s@])[^\s@]+@[^\s@]+\.[^\s@]+/g
const TOKEN_LIKE_PATTERN = /[\w-]{32,}/g

type AntigravityUsageFailure = {
  failureKind: UsageRateLimitFailureKind
  /** Missing authentication requires sign-in guidance. */
  signedOut: boolean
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
function classifyAntigravityUsageFailure(output: string): AntigravityUsageFailure | null {
  for (const error of parseStructuredErrors(output)) {
    const classified = classifyStructured(error)
    if (classified) {
      return classified
    }
  }
  const lowered = output.toLowerCase()
  if (SIGNED_OUT_PHRASES.some((phrase) => lowered.includes(phrase))) {
    return { failureKind: 'missing-credentials', signedOut: true }
  }
  return null
}

/** One bounded line of agy's error text, safe to show in the status bar. */
function formatAgyErrorForDisplay(text: string): string | null {
  const line = redactString(stripTerminalControl(text))
    .replace(/\s+/g, ' ')
    .trim()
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

export function antigravityUsageUnavailable(
  message: string,
  failureKind: UsageRateLimitFailureKind,
  now: number
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: now,
    error: message,
    // Report absent CLI/signed-out/unsupported account as actionable unavailable guidance, not recurring refresh error (#7809,#14227).
    status: 'unavailable',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind }
  }
}

export function antigravityUsageFailed(
  message: string,
  failureKind: UsageRateLimitFailureKind,
  now: number
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: now,
    error: message,
    status: 'error',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind }
  }
}

export function antigravitySpawnFailureMessage(error: unknown): string {
  return `Antigravity usage is not available. The Antigravity CLI could not be started: ${error instanceof Error ? error.message : 'unknown error'}.`
}

function wslExitIndicatesCommandMissing(error: AcpAgentExitedError): boolean {
  const text = error.message.toLowerCase()
  return (
    text.includes('no such file or directory') ||
    text.includes('not found') ||
    text.includes('execvpe')
  )
}

export function classifyAntigravityAcpQuotaError(
  error: unknown,
  context: {
    wslLabel: string | null
    wslEnvironmentResolved: boolean
    hostFingerprint: string | null
    notFound: () => ProviderRateLimits
    now: () => number
  }
): ProviderRateLimits {
  const { wslLabel, wslEnvironmentResolved, hostFingerprint, notFound, now } = context
  if (
    error instanceof AcpAuthRequiredError ||
    (error instanceof AcpAgentError && error.code === ACP_AUTH_REQUIRED_CODE)
  ) {
    return antigravityUsageUnavailable(
      'Antigravity usage is not available. Sign in with `agy` to report this account’s quota.',
      'missing-credentials',
      now()
    )
  }
  if (error instanceof AcpAgentError && error.code === ACP_METHOD_NOT_FOUND_CODE) {
    markHostAntigravityAcpQuotaUnadvertised(hostFingerprint)
    return antigravityUsageUnavailable(UNSUPPORTED_ACP_QUOTA_REASON, 'usage-unavailable', now())
  }
  if (
    error instanceof AcpRequestTimeoutError ||
    (error instanceof AgentModelCatalogProbeError && error.reason === 'timeout')
  ) {
    return antigravityUsageFailed(
      'Antigravity usage is not available. The Antigravity ACP server did not answer in time.',
      'usage-unavailable',
      now()
    )
  }
  if (providerExecutableMissing(error)) {
    return notFound()
  }
  if (error instanceof AcpAgentError) {
    const failure = classifyAntigravityUsageFailure(error.message)
    if (failure?.signedOut) {
      return antigravityUsageUnavailable(
        'Antigravity usage is not available. Sign in with `agy` to report this account’s quota.',
        failure.failureKind,
        now()
      )
    }
    if (failure) {
      return antigravityUsageFailed(
        FAILURE_REASONS[failure.failureKind] ??
          'Antigravity usage is not available. The ACP server could not read this account’s quota.',
        failure.failureKind,
        now()
      )
    }
    const agyError = formatAgyErrorForDisplay(error.message)
    if (agyError) {
      return antigravityUsageFailed(
        `Antigravity usage is not available. agy reported: ${agyError}`,
        'parse',
        now()
      )
    }
  }
  if (wslLabel && error instanceof AcpAgentExitedError && wslExitIndicatesCommandMissing(error)) {
    return wslEnvironmentResolved
      ? notFound()
      : antigravityUsageFailed(
          `Antigravity usage is not available. The login environment in ${wslLabel} could not be read. Try refreshing again.`,
          'cli-unavailable',
          now()
        )
  }
  return antigravityUsageFailed(antigravitySpawnFailureMessage(error), 'cli-unavailable', now())
}
