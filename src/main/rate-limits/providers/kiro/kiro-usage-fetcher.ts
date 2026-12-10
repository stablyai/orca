import { createHmac, randomBytes } from 'node:crypto'
import type {
  KiroAccountStatus,
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { getMainHttpClient } from '../../../network/http-client'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import {
  isKiroTokenExpired,
  readKiroAuthSession,
  type KiroAuthReadOptions,
  type KiroAuthSession,
  type KiroCredentialSource
} from './kiro-auth'
import { mapKiroUsageLimits } from './kiro-usage-mapping'

const API_TIMEOUT_MS = 10_000
const DEFAULT_REGION = 'us-east-1'
// Allowlist only Kiro's known CodeWhisperer/Q regional endpoints to prevent SSRF via untrusted profile ARNs.
const USAGE_ENDPOINTS: Readonly<Record<string, string>> = {
  'us-east-1': 'https://codewhisperer.us-east-1.amazonaws.com/',
  'eu-central-1': 'https://q.eu-central-1.amazonaws.com/'
}
const CREDENTIAL_IDENTITY_KEY = randomBytes(32)

export type KiroUsageResolution = {
  configured: boolean
  rateLimits: ProviderRateLimits
  accountStatus: KiroAccountStatus
}

export type KiroUsageFetchOptions = KiroAuthReadOptions & {
  signal?: AbortSignal
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>
}

export function readProfileRegion(profileArn: string): string | null {
  // arn:aws:codewhisperer:<region>:<account>:profile/<id>
  const parts = profileArn.split(':')
  const isProfileArn =
    parts.length === 6 &&
    parts[0] === 'arn' &&
    parts[2] === 'codewhisperer' &&
    parts[5].startsWith('profile/') &&
    !/\s/.test(profileArn)
  return isProfileArn ? parts[3] : null
}

function buildAuthProvenance(session: KiroAuthSession, region: string | null): string {
  const identity =
    session.profileArn ?? `${session.source}:${session.authKind}:${region ?? 'unknown'}`
  return createHmac('sha256', CREDENTIAL_IDENTITY_KEY).update(identity).digest('hex')
}

function errorSnapshot(args: {
  status: 'unavailable' | 'error'
  error: string
  failureKind: UsageRateLimitFailureKind
  credentialSource?: KiroCredentialSource
  authProvenance?: string
  retryAtMs?: number
}): ProviderRateLimits {
  return {
    provider: 'kiro',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error: args.error,
    status: args.status,
    usageMetadata: {
      source: 'oauth',
      failureKind: args.failureKind,
      ...(args.credentialSource ? { credentialSource: args.credentialSource } : {}),
      ...(args.authProvenance ? { authProvenance: args.authProvenance } : {}),
      ...(args.retryAtMs !== undefined ? { retryAtMs: args.retryAtMs } : {})
    }
  }
}

function failureResolution(args: {
  configured: boolean
  signedIn: boolean
  tokenFresh: boolean
  status: 'unavailable' | 'error'
  error: string
  accountError?: string | null
  failureKind: UsageRateLimitFailureKind
  credentialSource?: KiroCredentialSource
  region?: string | null
  authProvenance?: string
  retryAtMs?: number
}): KiroUsageResolution {
  return {
    configured: args.configured,
    rateLimits: errorSnapshot(args),
    accountStatus: {
      signedIn: args.signedIn,
      planType: null,
      region: args.region ?? null,
      credentialSource: args.credentialSource ?? null,
      tokenFresh: args.tokenFresh,
      error: args.accountError === undefined ? args.error : args.accountError
    }
  }
}

function needsKiroRefresh(
  session: KiroAuthSession,
  region: string | null,
  authProvenance: string
): KiroUsageResolution {
  const message =
    session.source === 'kiro-ide'
      ? 'Kiro sign-in expired. Open Kiro or run kiro-cli on this computer, then retry usage.'
      : 'Kiro CLI sign-in expired. Run kiro-cli on the computer running Orca, then retry usage.'
  return failureResolution({
    configured: true,
    signedIn: true,
    tokenFresh: false,
    status: 'error',
    error: message,
    failureKind: 'delegated-refresh-required',
    credentialSource: session.source,
    region,
    authProvenance
  })
}

function resolveRegionForSession(session: KiroAuthSession): string | null {
  return session.profileArn
    ? readProfileRegion(session.profileArn)
    : (session.region ?? DEFAULT_REGION)
}

/** Read Kiro monthly credit usage using kiro-cli's SQLite login or Kiro IDE's SSO token cache. */
export async function resolveKiroUsage(
  options: KiroUsageFetchOptions = {}
): Promise<KiroUsageResolution> {
  const read = await readKiroAuthSession(options)
  if (read.status === 'missing') {
    return failureResolution({
      configured: false,
      signedIn: false,
      tokenFresh: false,
      status: 'unavailable',
      error: 'Not signed in to Kiro CLI. Run kiro-cli login.',
      accountError: null,
      failureKind: 'missing-credentials'
    })
  }
  if (read.status === 'error') {
    return failureResolution({
      configured: false,
      signedIn: false,
      tokenFresh: false,
      status: 'error',
      error: read.error,
      failureKind: 'keychain-unavailable'
    })
  }

  const { session } = read
  const region = resolveRegionForSession(session)
  const authProvenance = buildAuthProvenance(session, region)

  if (isKiroTokenExpired(session.expiresAt, options.nowMs)) {
    return needsKiroRefresh(session, region, authProvenance)
  }

  const endpoint = region ? USAGE_ENDPOINTS[region] : undefined
  if (!endpoint) {
    return failureResolution({
      configured: true,
      signedIn: true,
      tokenFresh: true,
      status: 'error',
      error: `Kiro usage is not available for the ${region ?? 'unknown'} profile region`,
      failureKind: 'usage-unavailable',
      credentialSource: session.source,
      region,
      authProvenance
    })
  }

  const fetchFn = options.fetchImpl ?? ((url, init) => getMainHttpClient().fetch(url, init))
  const requestBody = {
    ...(session.profileArn ? { profileArn: session.profileArn } : {}),
    origin: session.source === 'kiro-ide' ? 'AI_EDITOR' : 'CLI',
    resourceType: 'AGENTIC_REQUEST'
  }

  let response: Response
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/x-amz-json-1.0',
        'X-Amz-Target': 'AmazonCodeWhispererService.GetUsageLimits',
        Authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify(requestBody),
      signal: abortSignalWithTimeout(options.signal, API_TIMEOUT_MS)
    })
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : 'Kiro usage request failed'
    return failureResolution({
      configured: true,
      signedIn: true,
      tokenFresh: true,
      status: 'error',
      error: rawMessage.replaceAll(session.accessToken, '[redacted]'),
      failureKind: 'network',
      credentialSource: session.source,
      region,
      authProvenance
    })
  }

  if (!response.ok) {
    const retryAfterMs =
      response.status === 429
        ? parseUsageRetryAfterMs(response.headers.get('retry-after'), options.nowMs)
        : null
    await cancelUnreadResponseBody(response)
    if (response.status === 401 || response.status === 403) {
      return needsKiroRefresh(session, region, authProvenance)
    }
    return failureResolution({
      configured: true,
      signedIn: true,
      tokenFresh: true,
      status: 'error',
      error: `Kiro usage request failed (${response.status})`,
      failureKind: response.status === 429 ? 'rate-limited' : 'server',
      credentialSource: session.source,
      region,
      authProvenance,
      ...(retryAfterMs !== null ? { retryAtMs: (options.nowMs ?? Date.now()) + retryAfterMs } : {})
    })
  }

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    return failureResolution({
      configured: true,
      signedIn: true,
      tokenFresh: true,
      status: 'error',
      error: 'Could not parse Kiro usage response',
      failureKind: 'parse',
      credentialSource: session.source,
      region,
      authProvenance
    })
  }

  const rateLimits = mapKiroUsageLimits(payload, {
    source: 'oauth',
    credentialSource: session.source,
    authProvenance
  })
  return {
    configured: true,
    rateLimits,
    accountStatus: {
      signedIn: true,
      planType: rateLimits.planType ?? null,
      region,
      credentialSource: session.source,
      tokenFresh: true,
      error: rateLimits.error
    }
  }
}

export async function fetchKiroRateLimits(
  options: KiroUsageFetchOptions = {}
): Promise<Pick<KiroUsageResolution, 'configured' | 'rateLimits'>> {
  const { configured, rateLimits } = await resolveKiroUsage(options)
  return { configured, rateLimits }
}

export async function readKiroAccountStatus(
  options: KiroUsageFetchOptions = {}
): Promise<KiroAccountStatus> {
  const resolved = await resolveKiroUsage(options)
  return resolved.accountStatus
}
