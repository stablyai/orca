import { getRateLimitHttpClient } from '../../rate-limit-http-client'
import {
  readZcodeUsageCredentials,
  resolveUsageCredentials,
  ZCODE_PLAN_CREDENTIAL_SOURCE,
  type ZcodePlanCredential,
  type ZcodeUsageCredentials,
  type ZcodeUsageCredentialOptions
} from './zcode-usage-credentials'

import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import {
  deleteCachedZcodeTeamScope,
  getCachedZcodeTeamScope,
  isMissingPersonalCodingPlanError,
  resolveZcodeTeamQuotaFallback,
  setCachedZcodeTeamScope,
  type ZcodeQuotaAttempt,
  type ZcodeTeamScope
} from './zcode-team-plan'
import { mapZcodeQuotaLimits } from './zcode-usage-mapping'
import { asPlainRecord } from '#shared/validation/plain-record'

const API_TIMEOUT_MS = 15_000

function unavailable(error: string): ProviderRateLimits {
  return {
    provider: 'zcode',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error,
    status: 'unavailable',
    usageMetadata: { source: 'web', failureKind: 'missing-credentials' }
  }
}

function failed(
  error: string,
  failureKind: UsageRateLimitFailureKind,
  authProvenance: string,
  retryAtMs?: number | null
): ProviderRateLimits {
  return {
    provider: 'zcode',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error,
    status: 'error',
    usageMetadata: {
      source: 'web',
      failureKind,
      authProvenance,
      ...(retryAtMs != null ? { retryAtMs } : {})
    }
  }
}

function redactCredential(error: string, apiKey: string): string {
  return error.replaceAll(apiKey, '[redacted]')
}

export async function fetchZcodeRateLimits(
  options: ZcodeUsageCredentialOptions & {
    planCredential?: ZcodePlanCredential | null
    signal?: AbortSignal
  } = {}
): Promise<ProviderRateLimits> {
  const plan = options.planCredential
  const saved = plan
    ? resolveUsageCredentials(plan.apiKey, plan.baseUrl, ZCODE_PLAN_CREDENTIAL_SOURCE)
    : null
  if (plan && !saved) {
    return failed('The saved GLM Coding Plan API key is unusable', 'parse', '')
  }
  const cli = saved ? null : readZcodeUsageCredentials(options)
  if (cli?.status === 'unavailable' && cli.reason === 'unsupported-rules') {
    return unavailable(
      'Orca cannot automatically read Coding Plan credentials with these ZCode provider or model rules. Save a GLM Coding Plan API key in Settings > Accounts.'
    )
  }
  if (cli?.status === 'error') {
    return failed(
      cli.reason === 'os-keychain'
        ? 'ZCode CLI credentials use OS keychain encryption and cannot be read automatically. Save a GLM Coding Plan API key in Settings.'
        : 'Could not read the selected ZCode CLI Coding Plan credential',
      'parse',
      ''
    )
  }
  const credentials = saved ?? (cli?.status === 'ok' ? cli.credentials : null)
  if (!credentials) {
    return unavailable('ZCode Coding Plan credentials are not configured')
  }
  const source = saved ? ZCODE_PLAN_CREDENTIAL_SOURCE : cli?.status === 'ok' ? cli.source : ''
  const result = await fetchUsage(credentials, source, options.signal)
  if (!saved) {
    const current = readZcodeUsageCredentials(options)
    if (
      current.status !== 'ok' ||
      current.credentials.authProvenance !== credentials.authProvenance
    ) {
      return unavailable('ZCode Coding Plan account changed during refresh')
    }
  }
  return { ...result, usageMetadata: { ...result.usageMetadata, credentialSource: source } }
}

async function requestQuota(
  credentials: ZcodeUsageCredentials,
  credentialSource: string,
  teamScope: ZcodeTeamScope | null,
  signal: AbortSignal
): Promise<ZcodeQuotaAttempt> {
  const url = teamScope ? `${credentials.quotaUrl}?type=2` : credentials.quotaUrl
  const headers: Record<string, string> = {
    Authorization: credentials.apiKey,
    'Accept-Language': 'en-US,en',
    'Content-Type': 'application/json'
  }
  if (teamScope) {
    headers['bigmodel-organization'] = teamScope.organizationId
    headers['bigmodel-project'] = teamScope.projectId
  }

  let response: Response
  try {
    response = await getRateLimitHttpClient().fetch(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers,
      signal
    })
  } catch (error) {
    return {
      kind: 'transient',
      reading: failed(
        redactCredential(
          error instanceof Error ? error.message : 'ZCode quota request failed',
          credentials.apiKey
        ),
        'network',
        credentials.authProvenance
      )
    }
  }

  if (!response.ok) {
    const retryAfterMs =
      response.status === 429 || response.status >= 500
        ? parseUsageRetryAfterMs(response.headers.get('Retry-After'))
        : null
    await cancelUnreadResponseBody(response)
    const retryAtMs = retryAfterMs !== null ? Date.now() + retryAfterMs : null
    const reading = failed(
      `ZCode quota request failed (${response.status})`,
      response.status === 429 ? 'rate-limited' : 'server',
      credentials.authProvenance,
      retryAtMs
    )
    return {
      kind: response.status === 429 || response.status >= 500 ? 'transient' : 'failed',
      reading
    }
  }

  let payload: Record<string, unknown> | null
  try {
    payload = asPlainRecord(await response.json())
  } catch (error) {
    if (error instanceof SyntaxError) {
      return {
        kind: 'failed',
        reading: failed('Could not parse ZCode quota response', 'parse', credentials.authProvenance)
      }
    }
    return {
      kind: 'transient',
      reading: failed(
        redactCredential(
          error instanceof Error ? error.message : 'ZCode quota request failed',
          credentials.apiKey
        ),
        'network',
        credentials.authProvenance
      )
    }
  }
  const data = asPlainRecord(payload?.data)
  const code = payload?.code
  const reported = data?.limits
  if (
    payload?.success !== true ||
    (code !== undefined && code !== 0 && code !== 200) ||
    !Array.isArray(reported)
  ) {
    const msg = payload?.msg
    const message = typeof msg === 'string' ? msg : 'Invalid ZCode quota response'
    return {
      kind: 'api-error',
      code,
      message,
      reading: failed(
        redactCredential(message, credentials.apiKey),
        'parse',
        credentials.authProvenance
      )
    }
  }

  const reading = mapZcodeQuotaLimits(
    reported,
    data ?? {},
    credentialSource,
    credentials.authProvenance
  )
  if (!reading) {
    return {
      kind: 'failed',
      reading: failed(
        'ZCode quota response contained no usable limits',
        'parse',
        credentials.authProvenance
      )
    }
  }

  return { kind: 'ok', reading }
}

async function fetchUsage(
  credentials: ZcodeUsageCredentials,
  credentialSource: string,
  callerSignal?: AbortSignal
): Promise<ProviderRateLimits> {
  const signal = abortSignalWithTimeout(callerSignal, API_TIMEOUT_MS)
  const cachedTeam = getCachedZcodeTeamScope(credentials.authProvenance)
  let rejectedTeamScope: ZcodeTeamScope | null = null
  let rejectedTeamReading: ProviderRateLimits | null = null
  if (cachedTeam) {
    const teamAttempt = await requestQuota(credentials, credentialSource, cachedTeam, signal)
    if (teamAttempt.kind === 'ok') {
      // Renew TTL on healthy reads so multi-project accounts don't restart discovery every 30m.
      setCachedZcodeTeamScope(credentials.authProvenance, cachedTeam)
      return teamAttempt.reading
    }
    if (signal.aborted || teamAttempt.kind === 'transient') {
      return teamAttempt.reading
    }
    deleteCachedZcodeTeamScope(credentials.authProvenance)
    rejectedTeamScope = cachedTeam
    rejectedTeamReading = teamAttempt.reading
  }

  const personal = await requestQuota(credentials, credentialSource, null, signal)
  if (personal.kind === 'ok') {
    return personal.reading
  }
  if (
    personal.kind !== 'api-error' ||
    !isMissingPersonalCodingPlanError(personal.code, personal.message) ||
    signal.aborted
  ) {
    return personal.reading
  }

  return resolveZcodeTeamQuotaFallback({
    credentials,
    signal,
    rejectedTeamScope,
    rejectedTeamReading,
    requestScope: (scope) => requestQuota(credentials, credentialSource, scope, signal),
    buildError: (message, failureKind, retryAtMs) =>
      failed(message, failureKind, credentials.authProvenance, retryAtMs)
  })
}
