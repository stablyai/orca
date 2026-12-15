import { createHmac, randomBytes } from 'node:crypto'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import { requestCustomEndpointJson } from './claude-custom-endpoint-quota-http'
import {
  buildCustomEndpointQuotaUrl,
  parseCustomEndpointKeyQuota,
  parseCustomEndpointSeatQuota
} from './claude-custom-endpoint-quota-parser'
import type { ClaudeCustomEndpointConfig } from './claude-non-subscription-auth'
import { abortedClaudeRateLimitResult, makeClaudeUsageResult } from './claude-usage-result'

const SEAT_QUOTA_PATH = '/quota-api/seats'
const KEY_QUOTA_PATH = '/v1/me/quota'
const SEAT_QUOTA_TIMEOUT_MS = 5_000
const TOTAL_REQUEST_BUDGET_MS = 10_000
const UNSUPPORTED_HOLD_MS = 15 * 60 * 1000
const DEFAULT_RATE_LIMIT_HOLD_MS = 60 * 1000
const MAX_HOLD_ENTRIES = 64

// Process-scoped HMAC key prevents offline dictionary guessing of relay URLs or keys from metadata.
const EPHEMERAL_IDENTITY_KEY = randomBytes(32)

const unsupportedEndpointHold = new Map<string, number>()
const rateLimitedEndpointHold = new Map<string, number>()

export type ClaudeCustomEndpointQuotaOptions = {
  endpoint: ClaudeCustomEndpointConfig
  networkProxySettings?: NetworkProxySettings
  ignoreUnsupportedHold?: boolean
  signal?: AbortSignal
}

/** Opaque per-process identity distinguishing custom relay URL/credential changes in provenance checks. */
export function customEndpointCredentialSource(endpoint: ClaudeCustomEndpointConfig): string {
  const mountRoot = buildCustomEndpointQuotaUrl(endpoint.baseUrl, '/') ?? endpoint.baseUrl
  const digest = createHmac('sha256', EPHEMERAL_IDENTITY_KEY)
    .update(`${mountRoot}\0${endpoint.apiKey}`)
    .digest('hex')
    .slice(0, 16)
  return `custom-endpoint:${digest}`
}

function recordBoundedHold(
  cache: Map<string, number>,
  key: string,
  until: number,
  now: number
): void {
  if (!cache.has(key) && cache.size >= MAX_HOLD_ENTRIES) {
    for (const [entryKey, entryUntil] of cache) {
      if (entryUntil <= now) {
        cache.delete(entryKey)
      }
    }
    if (cache.size >= MAX_HOLD_ENTRIES) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) {
        cache.delete(oldest)
      }
    }
  }
  cache.set(key, until)
}

function recordRateLimitHold(
  credentialSource: string,
  retryAfterMs: number | null,
  now: number
): void {
  const nextUntil = now + (retryAfterMs ?? DEFAULT_RATE_LIMIT_HOLD_MS)
  const existingUntil = rateLimitedEndpointHold.get(credentialSource) ?? 0
  // Do not shorten an active server-requested Retry-After hold when a forced retry gets a headerless 429.
  const until = retryAfterMs !== null ? nextUntil : Math.max(existingUntil, nextUntil)
  recordBoundedHold(rateLimitedEndpointHold, credentialSource, until, now)
}

function makeTransientFailureResult(
  credentialSource: string,
  failureKind: UsageRateLimitFailureKind
): ProviderRateLimits {
  // Keep 429 Retry-After holds scoped per relay in rateLimitedEndpointHold rather than on the shared
  // Claude slot metadata so switching relays or back to OAuth is not blocked by an old relay's backoff.
  return makeClaudeUsageResult('error', 'Claude usage is unavailable.', {
    source: 'web',
    attemptedSources: ['web'],
    credentialSource,
    failureKind,
    apiKeyBilling: true
  })
}

/**
 * Probes read-only quota endpoints (`/quota-api/seats`, then `/v1/me/quota`) inside a configured
 * non-official Anthropic-compatible Claude relay mount. Returns null when unsupported so callers
 * fall back to standard API-key billing behavior.
 */
export async function fetchClaudeCustomEndpointQuota(
  options: ClaudeCustomEndpointQuotaOptions
): Promise<ProviderRateLimits | null> {
  const { endpoint, networkProxySettings, ignoreUnsupportedHold, signal } = options
  if (signal?.aborted) {
    return abortedClaudeRateLimitResult()
  }

  const now = Date.now()
  const credentialSource = customEndpointCredentialSource(endpoint)
  const heldUntil = unsupportedEndpointHold.get(credentialSource)
  if (!ignoreUnsupportedHold && heldUntil !== undefined && heldUntil > now) {
    return null
  }
  const rateLimitedUntil = rateLimitedEndpointHold.get(credentialSource)
  if (!ignoreUnsupportedHold && rateLimitedUntil !== undefined && rateLimitedUntil > now) {
    return makeTransientFailureResult(credentialSource, 'rate-limited')
  }

  const deadline = now + TOTAL_REQUEST_BUDGET_MS
  const remainingMs = (): number => Math.max(0, deadline - Date.now())
  let transientFailure: {
    failureKind: UsageRateLimitFailureKind
    retryAfterMs: number | null
  } | null = null

  const seatsUrl = buildCustomEndpointQuotaUrl(endpoint.baseUrl, SEAT_QUOTA_PATH)
  if (!seatsUrl) {
    return null
  }

  const seatsBudget = Math.min(SEAT_QUOTA_TIMEOUT_MS, remainingMs())
  if (seatsBudget > 0) {
    const seatsResult = await requestCustomEndpointJson(
      seatsUrl,
      endpoint,
      networkProxySettings,
      signal,
      seatsBudget
    )
    if (signal?.aborted) {
      return abortedClaudeRateLimitResult()
    }
    if (seatsResult.ok) {
      const parsed = parseCustomEndpointSeatQuota(seatsResult.payload, Date.now())
      if (parsed) {
        unsupportedEndpointHold.delete(credentialSource)
        rateLimitedEndpointHold.delete(credentialSource)
        return {
          ...parsed,
          usageMetadata: { ...parsed.usageMetadata, credentialSource }
        }
      }
    } else if (seatsResult.transient) {
      transientFailure = {
        failureKind: seatsResult.failureKind ?? 'network',
        retryAfterMs: seatsResult.retryAfterMs ?? null
      }
      // Stop immediately on 429 so we do not send another request with the same rate-limited key.
      if (transientFailure.failureKind === 'rate-limited') {
        recordRateLimitHold(credentialSource, transientFailure.retryAfterMs, Date.now())
        return makeTransientFailureResult(credentialSource, transientFailure.failureKind)
      }
    }
  } else {
    transientFailure = { failureKind: 'network', retryAfterMs: null }
  }

  const keyQuotaUrl = buildCustomEndpointQuotaUrl(endpoint.baseUrl, KEY_QUOTA_PATH)
  const keyBudget = remainingMs()
  if (keyQuotaUrl && !signal?.aborted) {
    if (keyBudget > 0) {
      const keyResult = await requestCustomEndpointJson(
        keyQuotaUrl,
        endpoint,
        networkProxySettings,
        signal,
        keyBudget
      )
      if (signal?.aborted) {
        return abortedClaudeRateLimitResult()
      }
      if (keyResult.ok) {
        const parsed = parseCustomEndpointKeyQuota(keyResult.payload, Date.now())
        if (parsed) {
          unsupportedEndpointHold.delete(credentialSource)
          rateLimitedEndpointHold.delete(credentialSource)
          return {
            ...parsed,
            usageMetadata: { ...parsed.usageMetadata, credentialSource }
          }
        }
      } else if (keyResult.transient) {
        const keyFailure = {
          failureKind: keyResult.failureKind ?? 'network',
          retryAfterMs: keyResult.retryAfterMs ?? null
        }
        // Always prefer rate-limited/Retry-After over an earlier 5xx/network failure so polling backs off.
        if (!transientFailure || keyFailure.failureKind === 'rate-limited') {
          transientFailure = keyFailure
        }
      }
    } else if (!transientFailure) {
      transientFailure = { failureKind: 'network', retryAfterMs: null }
    }
  }

  if (transientFailure) {
    if (transientFailure.failureKind === 'rate-limited') {
      recordRateLimitHold(credentialSource, transientFailure.retryAfterMs, Date.now())
    }
    return makeTransientFailureResult(credentialSource, transientFailure.failureKind)
  }

  const unsupportedNow = Date.now()
  recordBoundedHold(
    unsupportedEndpointHold,
    credentialSource,
    unsupportedNow + UNSUPPORTED_HOLD_MS,
    unsupportedNow
  )
  return null
}
