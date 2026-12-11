import { BoundedMap } from '../../../shared/collections/bounded-map'
import { parseRetryAfterHeaderMs } from '../../../shared/network/retry-after-header'
import {
  getGhRateLimitBlockedUntilMs,
  ghRateLimitScopeKey,
  recordGhPrimaryRateLimit
} from '../../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import { getMainHttpClient } from '../../network/http-client'

const RETRY_AFTER_MAX_MS = 60 * 60_000
const NATIVE_GITHUB_SCOPE = ghRateLimitScopeKey('native', 'github.com')

export type GitHubReleaseApiToken = { token: string; rateLimitScope: string }

export type GitHubReleaseApiAuthHooks = {
  resolveToken: () => Promise<GitHubReleaseApiToken | null>
  rejectToken: () => void
  noteCoreSpend: () => void
}

let authHooks: GitHubReleaseApiAuthHooks | null = null

/** Registered by the main-process GitHub module so CLI/headless callers stay free of gh-exec imports. */
export function registerGitHubReleaseApiAuthHooks(hooks: GitHubReleaseApiAuthHooks | null): void {
  authHooks = hooks
}

type CachedReleaseJson = { etag: string; payload: unknown; bytes: number }
const releaseJsonByUrl = new BoundedMap<string, CachedReleaseJson>({
  maxEntries: 64,
  maxBytes: 4 * 1024 * 1024,
  maxEntryBytes: 512 * 1024,
  idleEvictMs: 10 * 60_000,
  sizeOf: (value, key) => Buffer.byteLength(key) + Buffer.byteLength(value.etag) + value.bytes
})

function isPrimaryRateLimited(res: Response): boolean {
  return (
    (res.status === 429 || res.status === 403) && res.headers.get('x-ratelimit-remaining') === '0'
  )
}

/** GitHub's secondary limit: a retry-after header, or its message when the header is absent. Reads the body. */
async function isSecondaryRateLimited(res: Response): Promise<boolean> {
  if (res.headers.get('retry-after') !== null) {
    return true
  }
  const text = await res.text().catch(() => '')
  return /secondary rate limit/i.test(text)
}

function resetAtMsFromHeaders(headers: Headers, nowMs: number): number | null {
  const retryAfterMs = parseRetryAfterHeaderMs(
    headers.get('retry-after'),
    RETRY_AFTER_MAX_MS,
    nowMs
  )
  if (retryAfterMs !== null) {
    return nowMs + retryAfterMs
  }
  const resetEpochSeconds = Number(headers.get('x-ratelimit-reset'))
  return resetEpochSeconds > 0 ? resetEpochSeconds * 1000 : null
}

let rejectedEnvToken: { token: string; expiresAt: number } | null = null
const ENV_TOKEN_REJECT_TTL_MS = 5 * 60_000

function envTokenFallback(): GitHubReleaseApiToken | null {
  const token = (process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? '').trim()
  if (!token) {
    return null
  }
  if (
    rejectedEnvToken &&
    rejectedEnvToken.token === token &&
    rejectedEnvToken.expiresAt > Date.now()
  ) {
    return null
  }
  return { token, rateLimitScope: NATIVE_GITHUB_SCOPE }
}

/**
 * Fetch a public GitHub REST JSON endpoint using ambient `gh` auth when available,
 * ETag (`If-None-Match`) for quota-free 304s, and unauthenticated fallback on 401/403.
 */
export async function fetchGitHubPublicApiJson(
  url: string,
  options: { signal?: AbortSignal; errorLabel?: string } = {}
): Promise<unknown> {
  const { fetch } = getMainHttpClient()
  const cached = releaseJsonByUrl.get(url)
  const credential = authHooks ? await authHooks.resolveToken() : envTokenFallback()
  const tokenBucketBlocked =
    credential !== null &&
    getGhRateLimitBlockedUntilMs('core', Date.now(), credential.rateLimitScope) !== null
  const token = tokenBucketBlocked ? null : (credential?.token ?? null)

  const doFetch = (authToken: string | null): Promise<Response> => {
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json' }
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`
    }
    if (cached) {
      headers['If-None-Match'] = cached.etag
    }
    return fetch(url, { headers, signal: options.signal })
  }

  let usedToken = token !== null
  let res = await doFetch(token)
  if (token && res.status === 401) {
    await res.body?.cancel().catch(() => undefined)
    if (authHooks) {
      authHooks.rejectToken()
    } else {
      rejectedEnvToken = { token, expiresAt: Date.now() + ENV_TOKEN_REJECT_TTL_MS }
    }
    usedToken = false
    res = await doFetch(null)
  } else if (token && isPrimaryRateLimited(res)) {
    const resetAtMs = resetAtMsFromHeaders(res.headers, Date.now())
    if (resetAtMs !== null && credential) {
      recordGhPrimaryRateLimit('core', resetAtMs, credential.rateLimitScope)
    }
    await res.body?.cancel().catch(() => undefined)
    usedToken = false
    res = await doFetch(null)
  } else if (token && res.status === 403 && !(await isSecondaryRateLimited(res))) {
    // Why: a non-quota 403 (SSO enforcement, a token scoped away from this repo) says nothing against
    // public metadata; read it as before auth was added, and keep the token. A secondary limit asks
    // callers to wait, so it fails like any other error.
    await res.body?.cancel().catch(() => undefined)
    usedToken = false
    res = await doFetch(null)
  }

  if (res.status === 304 && cached) {
    await res.body?.cancel().catch(() => undefined)
    return cached.payload
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error(
      options.errorLabel
        ? `${options.errorLabel} release lookup failed (${res.status})`
        : `${url} answered ${res.status}`
    )
  }
  if (usedToken && credential?.rateLimitScope === NATIVE_GITHUB_SCOPE) {
    authHooks?.noteCoreSpend()
  }
  const text = await res.text()
  const payload: unknown = JSON.parse(text)
  const etag = res.headers.get('etag')?.trim()
  if (etag) {
    releaseJsonByUrl.delete(url)
    releaseJsonByUrl.set(url, { etag, payload, bytes: Buffer.byteLength(text) })
  }
  return payload
}

/** @internal — test-only */
export function _resetGitHubReleaseFetchCache(): void {
  releaseJsonByUrl.clear()
  rejectedEnvToken = null
  authHooks = null
}
