import * as z from 'zod'
import { getMainHttpClient } from '../../../network/http-client'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  loadProjectId,
  readAuthJson,
  readGeminiCredentials,
  saveGeminiCredentials,
  requestSignal,
  tryRefreshTokenFromBundle,
  type GeminiCredentials,
  type GeminiCredentialsSnapshot,
  type GoogleAuthEntry
} from './gemini-oauth-sources'
import {
  buildRateLimitBucket,
  deduplicateBuckets,
  deriveSessionSummary
} from './gemini-bucket-formatting'
import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'

const RETRIEVE_QUOTA_URL = 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota'

const QuotaBucketSchema = lazyZodSchema(() =>
  z.object({
    remainingFraction: z.number().finite(),
    resetTime: z.string().optional(),
    modelId: z.string()
  })
)
type QuotaBucket = z.infer<typeof QuotaBucketSchema>

function parseQuotaResponse(data: unknown): QuotaBucket[] {
  let rawBuckets: unknown[] = []
  if (Array.isArray(data)) {
    rawBuckets = data
  } else if (data && typeof data === 'object' && 'buckets' in data && Array.isArray(data.buckets)) {
    rawBuckets = data.buckets
  }
  return rawBuckets.flatMap((bucket) => {
    const parsed = QuotaBucketSchema.safeParse(bucket)
    return parsed.success ? [parsed.data] : []
  })
}

function geminiError(err: unknown, failureKind?: UsageRateLimitFailureKind): ProviderRateLimits {
  return {
    provider: 'gemini',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: err instanceof Error ? err.message : 'Unknown error',
    status: 'error',
    ...(failureKind ? { usageMetadata: { failureKind } } : {})
  }
}

async function fetchQuota(
  accessToken: string,
  projectId: string,
  signal: AbortSignal | undefined
): Promise<ProviderRateLimits> {
  try {
    const res = await getMainHttpClient().fetch(RETRIEVE_QUOTA_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ project: projectId }),
      signal: requestSignal(signal)
    })
    if (!res.ok) {
      return {
        provider: 'gemini',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: `Quota fetch failed (${res.status})`,
        status: 'error'
      }
    }
    const data: unknown = await res.json()
    const buckets = deduplicateBuckets(
      parseQuotaResponse(data).map((b) => ({ ...buildRateLimitBucket(b), modelId: b.modelId }))
    )
    return {
      provider: 'gemini',
      session: deriveSessionSummary(buckets),
      weekly: null,
      buckets,
      updatedAt: Date.now(),
      error: null,
      status: 'ok'
    }
  } catch (err) {
    return geminiError(err, classifyThrownUsageRequestError(err))
  }
}

function tokenRefreshFailed(): ProviderRateLimits {
  return {
    provider: 'gemini',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: 'Token refresh failed',
    status: 'error'
  }
}

function projectIdNotFound(): ProviderRateLimits {
  return {
    provider: 'gemini',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: 'Gemini project ID not found',
    status: 'error'
  }
}

function expiryFrom(expiresIn: number | undefined, fallback: number): number {
  return expiresIn ? Date.now() + expiresIn * 1000 : fallback
}

// OpenCode's auth.json is not ours to rewrite, so a token refreshed from it is kept here until it expires.
let authJsonRefreshed: { refreshToken: string; accessToken: string; expiresAt: number } | null =
  null

async function refreshAuthJsonToken(
  refreshToken: string,
  allowCliOAuth: boolean,
  signal: AbortSignal | undefined
): Promise<string | null> {
  const refreshed = await tryRefreshTokenFromBundle(refreshToken, allowCliOAuth, signal)
  if (!refreshed?.accessToken) {
    return null
  }
  authJsonRefreshed = refreshed.expiresIn
    ? {
        refreshToken,
        accessToken: refreshed.accessToken,
        expiresAt: expiryFrom(refreshed.expiresIn, 0)
      }
    : null
  return refreshed.accessToken
}

async function fetchViaAuthJson(
  auth: GoogleAuthEntry,
  geminiCliOAuthEnabled: boolean,
  signal: AbortSignal | undefined
): Promise<ProviderRateLimits> {
  const refreshToken = (auth.refresh || '').split('|')[0] ?? ''
  let accessToken: string | null = auth.access
  if (auth.expires < Date.now() || !accessToken) {
    const cached = authJsonRefreshed
    accessToken =
      cached?.refreshToken === refreshToken && cached.expiresAt > Date.now()
        ? cached.accessToken
        : await refreshAuthJsonToken(refreshToken, geminiCliOAuthEnabled, signal)
    if (!accessToken) {
      return tokenRefreshFailed()
    }
  }
  const fallbackProjectId =
    (auth.refresh || '').split('|')[1] || (auth.refresh || '').split('|')[2] || ''
  const projectId = await loadProjectId(accessToken, signal).catch(() => fallbackProjectId)
  if (!projectId) {
    return projectIdNotFound()
  }
  const result = await fetchQuota(accessToken, projectId, signal)
  if (result.status !== 'error' || !result.error?.includes('401') || signal?.aborted) {
    return result
  }
  const retried = await refreshAuthJsonToken(refreshToken, geminiCliOAuthEnabled, signal)
  if (!retried) {
    return result
  }
  const retryProjectId = await loadProjectId(retried, signal).catch(() => projectId)
  return fetchQuota(retried, retryProjectId, signal)
}

async function fetchViaOauthCreds(
  snapshot: GeminiCredentialsSnapshot,
  geminiCliOAuthEnabled: boolean,
  signal: AbortSignal | undefined
): Promise<ProviderRateLimits> {
  let current = snapshot
  // Gemini CLI may sign in or out meanwhile; only an unchanged file takes the refreshed token.
  const refresh = async (): Promise<string | null> => {
    const refreshed = await tryRefreshTokenFromBundle(
      current.credentials.refresh_token,
      geminiCliOAuthEnabled,
      signal
    )
    if (!refreshed?.accessToken || signal?.aborted) {
      return null
    }
    const credentials: GeminiCredentials = {
      ...current.credentials,
      access_token: refreshed.accessToken,
      expiry_date: expiryFrom(refreshed.expiresIn, current.credentials.expiry_date)
    }
    current = (await saveGeminiCredentials(credentials, current.raw)) ?? { ...current, credentials }
    return refreshed.accessToken
  }
  let accessToken: string | null = current.credentials.access_token
  if (current.credentials.expiry_date < Date.now()) {
    accessToken = await refresh()
    if (!accessToken) {
      return tokenRefreshFailed()
    }
  }
  const projectId = await loadProjectId(accessToken, signal).catch(() => '')
  if (!projectId) {
    return projectIdNotFound()
  }
  const result = await fetchQuota(accessToken, projectId, signal)
  if (result.status !== 'error' || !result.error?.includes('401') || signal?.aborted) {
    return result
  }
  const retried = await refresh()
  if (!retried) {
    return result
  }
  const retryProjectId = await loadProjectId(retried, signal).catch(() => '')
  return retryProjectId ? fetchQuota(retried, retryProjectId, signal) : result
}

export async function fetchGeminiRateLimits(
  geminiCliOAuthEnabled = false,
  signal?: AbortSignal
): Promise<ProviderRateLimits> {
  if (!geminiCliOAuthEnabled) {
    // OAuth sources include other apps' macOS folders; background polling requires user opt-in.
    return {
      provider: 'gemini',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: 'Gemini CLI OAuth is disabled in settings',
      status: 'unavailable'
    }
  }

  try {
    const authJson = await readAuthJson()
    if (authJson?.google?.type === 'oauth') {
      return await fetchViaAuthJson(authJson.google, geminiCliOAuthEnabled, signal)
    }
    const snapshot = await readGeminiCredentials()
    if (!snapshot) {
      return {
        provider: 'gemini',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: 'Gemini CLI credentials not found',
        status: 'unavailable'
      }
    }
    return await fetchViaOauthCreds(snapshot, geminiCliOAuthEnabled, signal)
  } catch (err) {
    return geminiError(err)
  }
}
