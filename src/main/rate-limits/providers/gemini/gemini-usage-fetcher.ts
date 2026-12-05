import { getMainHttpClient } from '../../../network/http-client'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  loadProjectId,
  readAuthJson,
  readGeminiAccountEmail,
  readGeminiCredentials,
  saveGeminiCredentials,
  tryRefreshTokenFromBundle,
  type GeminiCredentials,
  type GoogleAuthEntry
} from './gemini-oauth-sources'
import {
  buildRateLimitBucket,
  deduplicateBuckets,
  deriveSessionSummary
} from './gemini-bucket-formatting'
import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'

const API_TIMEOUT_MS = 10_000
const RETRIEVE_QUOTA_URL = 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota'

type QuotaBucket = { remainingFraction: number; resetTime: string; modelId: string }

function isQuotaBucket(o: unknown): o is QuotaBucket {
  return (
    typeof o === 'object' &&
    o !== null &&
    'remainingFraction' in o &&
    typeof o.remainingFraction === 'number' &&
    Number.isFinite(o.remainingFraction) &&
    'resetTime' in o &&
    typeof o.resetTime === 'string' &&
    'modelId' in o &&
    typeof o.modelId === 'string'
  )
}

function parseQuotaResponse(data: unknown): QuotaBucket[] {
  let rawBuckets: unknown[] = []
  if (Array.isArray(data)) {
    rawBuckets = data
  } else if (data && typeof data === 'object' && 'buckets' in data && Array.isArray(data.buckets)) {
    rawBuckets = data.buckets
  }
  return rawBuckets.filter((b) => isQuotaBucket(b))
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
  projectId?: string,
  email?: string | null
): Promise<ProviderRateLimits> {
  const controller = new AbortController()
  const timeout = setTimeout(() => {
    controller.abort()
  }, API_TIMEOUT_MS)
  try {
    const res = await getMainHttpClient().fetch(RETRIEVE_QUOTA_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(projectId ? { project: projectId } : {}),
      signal: controller.signal
    })
    if (!res.ok) {
      return {
        provider: 'gemini',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: `Quota fetch failed (${res.status})`,
        status: 'error',
        ...(email ? { usageMetadata: { authProvenance: email } } : {})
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
      status: 'ok',
      ...(email ? { usageMetadata: { authProvenance: email } } : {})
    }
  } catch (err) {
    return geminiError(err, classifyThrownUsageRequestError(err))
  } finally {
    clearTimeout(timeout)
  }
}

async function fetchViaAuthJson(
  auth: GoogleAuthEntry,
  geminiCliOAuthEnabled = false
): Promise<ProviderRateLimits> {
  let accessToken = auth.access
  const refreshToken = (auth.refresh || '').split('|')[0] ?? ''
  if (auth.expires < Date.now() || !accessToken) {
    const refreshResult = await tryRefreshTokenFromBundle(refreshToken, geminiCliOAuthEnabled)
    if (!refreshResult?.accessToken) {
      return {
        provider: 'gemini',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: 'Token refresh failed',
        status: 'error'
      }
    }
    accessToken = refreshResult.accessToken
  }
  const email = await readGeminiAccountEmail()
  const effectiveProjectId =
    (await loadProjectId(accessToken)) ||
    (auth.refresh || '').split('|')[1] ||
    (auth.refresh || '').split('|')[2] ||
    ''
  const result = await fetchQuota(accessToken, effectiveProjectId || undefined, email)
  if (result.status === 'error' && result.error?.includes('401')) {
    const refreshResult = await tryRefreshTokenFromBundle(refreshToken, geminiCliOAuthEnabled)
    if (refreshResult?.accessToken) {
      const newProjectId = await loadProjectId(refreshResult.accessToken).catch(() => '')
      return fetchQuota(refreshResult.accessToken, newProjectId || undefined, email)
    }
  }
  return result
}

async function fetchViaOauthCreds(
  creds: GeminiCredentials,
  geminiCliOAuthEnabled = false
): Promise<ProviderRateLimits> {
  let accessToken = creds.access_token
  let currentCreds = creds
  if (creds.expiry_date < Date.now()) {
    const refreshResult = await tryRefreshTokenFromBundle(
      creds.refresh_token,
      geminiCliOAuthEnabled
    )
    if (!refreshResult?.accessToken) {
      return {
        provider: 'gemini',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: 'Token refresh failed',
        status: 'error'
      }
    }
    accessToken = refreshResult.accessToken
    currentCreds = {
      ...creds,
      access_token: accessToken,
      expiry_date: refreshResult.expiresIn
        ? Date.now() + refreshResult.expiresIn * 1000
        : creds.expiry_date
    }
    await saveGeminiCredentials(currentCreds)
  }
  const email = await readGeminiAccountEmail()
  const projectId = await loadProjectId(accessToken).catch(() => '')
  const result = await fetchQuota(accessToken, projectId || undefined, email)
  if (result.status === 'error' && result.error?.includes('401')) {
    const refreshResult = await tryRefreshTokenFromBundle(
      currentCreds.refresh_token,
      geminiCliOAuthEnabled
    )
    if (refreshResult?.accessToken) {
      const newProjectId = await loadProjectId(refreshResult.accessToken).catch(() => '')
      await saveGeminiCredentials({
        ...currentCreds,
        access_token: refreshResult.accessToken,
        expiry_date: refreshResult.expiresIn
          ? Date.now() + refreshResult.expiresIn * 1000
          : currentCreds.expiry_date
      })
      return fetchQuota(refreshResult.accessToken, newProjectId || undefined, email)
    }
  }
  return result
}

export async function fetchGeminiRateLimits(
  geminiCliOAuthEnabled = false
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
    const result =
      authJson?.google?.type === 'oauth'
        ? await fetchViaAuthJson(authJson.google, geminiCliOAuthEnabled)
        : await (async () => {
            const creds = await readGeminiCredentials()
            return !creds
              ? ({
                  provider: 'gemini',
                  session: null,
                  weekly: null,
                  updatedAt: Date.now(),
                  error: 'Gemini CLI credentials not found',
                  status: 'unavailable'
                } satisfies ProviderRateLimits)
              : await fetchViaOauthCreds(creds, geminiCliOAuthEnabled)
          })()
    return result
  } catch (err) {
    return geminiError(err)
  }
}
