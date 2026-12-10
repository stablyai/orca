import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { readFetchResponseJsonWithinLimit } from '../../../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../../../network/http-client'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import {
  buildOpenRouterUsageReading,
  parseOpenRouterCreditsPayload,
  parseOpenRouterKeyPayload
} from './openrouter-payload'

export {
  buildOpenRouterUsageReading,
  parseOpenRouterCreditsPayload,
  parseOpenRouterKeyPayload,
  type OpenRouterCreditsSummary,
  type OpenRouterKeySummary
} from './openrouter-payload'

export const OPENROUTER_CREDITS_URL = 'https://openrouter.ai/api/v1/credits'
export const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key'
const OPENROUTER_REQUEST_TIMEOUT_MS = 15_000
const OPENROUTER_MAX_RESPONSE_BYTES = 32_768

export function openRouterUsageFailure(
  error: string | null,
  failureKind: UsageRateLimitFailureKind,
  status: 'error' | 'unavailable' = 'error',
  extra?: { retryAtMs?: number; credentialSource?: string }
): ProviderRateLimits {
  return {
    provider: 'openrouter',
    session: null,
    weekly: null,
    monthly: null,
    prepaidBalance: null,
    extraUsage: null,
    updatedAt: Date.now(),
    error,
    status,
    usageMetadata: {
      source: 'web',
      failureKind,
      ...(extra?.retryAtMs ? { retryAtMs: extra.retryAtMs } : {}),
      ...(extra?.credentialSource ? { credentialSource: extra.credentialSource } : {})
    }
  }
}

type JsonFetchResult =
  | { ok: true; payload: unknown }
  | {
      ok: false
      kind: 'auth' | 'forbidden' | 'rate-limited' | 'server' | 'network' | 'parse'
      status?: number
      retryAfterMs?: number | null
      timedOut?: boolean
    }

async function fetchOpenRouterJson(
  url: string,
  apiKey: string,
  timeout: AbortSignal,
  requestSignal: AbortSignal
): Promise<JsonFetchResult> {
  let response: Response
  try {
    response = await getMainHttpClient().fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      redirect: 'error',
      credentials: 'omit',
      signal: requestSignal
    })
  } catch {
    return { ok: false, kind: 'network', timedOut: timeout.aborted }
  }
  if (!response.ok) {
    const retryAfterMs =
      response.status === 429 ? parseUsageRetryAfterMs(response.headers.get('retry-after')) : null
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 401) {
      return { ok: false, kind: 'auth', status: response.status }
    }
    if (response.status === 403) {
      return { ok: false, kind: 'forbidden', status: response.status }
    }
    if (response.status === 429) {
      return { ok: false, kind: 'rate-limited', status: response.status, retryAfterMs }
    }
    return { ok: false, kind: 'server', status: response.status }
  }
  try {
    const payload = await readFetchResponseJsonWithinLimit<unknown>(
      response,
      OPENROUTER_MAX_RESPONSE_BYTES
    )
    return { ok: true, payload }
  } catch {
    return {
      ok: false,
      kind: requestSignal.aborted ? 'network' : 'parse',
      timedOut: timeout.aborted
    }
  }
}

function resolveLongestRetryAtMs(...results: readonly JsonFetchResult[]): number | undefined {
  let maxRetryAfterMs = 0
  for (const result of results) {
    if (
      !result.ok &&
      result.kind === 'rate-limited' &&
      typeof result.retryAfterMs === 'number' &&
      result.retryAfterMs > maxRetryAfterMs
    ) {
      maxRetryAfterMs = result.retryAfterMs
    }
  }
  return maxRetryAfterMs > 0 ? Date.now() + maxRetryAfterMs : undefined
}

function mapFailureResult(
  result: Extract<JsonFetchResult, { ok: false }>,
  meta: { credentialSource: string; retryAtMs?: number }
): ProviderRateLimits {
  if (result.kind === 'auth' || result.kind === 'forbidden') {
    return openRouterUsageFailure('OpenRouter rejected the API key', 'stale-token', 'error', meta)
  }
  if (result.kind === 'rate-limited') {
    const retryAtMs =
      meta.retryAtMs ?? (result.retryAfterMs ? Date.now() + result.retryAfterMs : undefined)
    return openRouterUsageFailure(
      'OpenRouter balance request was rate-limited',
      'rate-limited',
      'error',
      {
        ...meta,
        ...(retryAtMs ? { retryAtMs } : {})
      }
    )
  }
  if (result.kind === 'network') {
    return openRouterUsageFailure(
      result.timedOut
        ? 'OpenRouter balance request timed out'
        : 'OpenRouter balance request failed',
      'network',
      'error',
      meta
    )
  }
  if (result.kind === 'parse') {
    return openRouterUsageFailure(
      'OpenRouter returned an invalid balance payload',
      'parse',
      'error',
      meta
    )
  }
  return openRouterUsageFailure(
    `OpenRouter balance service returned HTTP ${result.status ?? 500}`,
    'server',
    'error',
    meta
  )
}

export async function fetchOpenRouterUsage(
  apiKey: string | null,
  credentialSource: 'saved' | 'env' | null,
  signal?: AbortSignal
): Promise<ProviderRateLimits> {
  if (!apiKey) {
    return openRouterUsageFailure(null, 'missing-credentials', 'unavailable')
  }
  const meta = { credentialSource: credentialSource === 'env' ? 'env' : 'api-key' }
  const timeout = AbortSignal.timeout(OPENROUTER_REQUEST_TIMEOUT_MS)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout

  // Probe /credits (account balance) and /key (key/budget cap) together; org/scoped keys may get 403 on /credits.
  const [creditsResult, keyResult] = await Promise.all([
    fetchOpenRouterJson(OPENROUTER_CREDITS_URL, apiKey, timeout, requestSignal),
    fetchOpenRouterJson(OPENROUTER_KEY_URL, apiKey, timeout, requestSignal)
  ])
  const retryAtMs = resolveLongestRetryAtMs(creditsResult, keyResult)
  const metaWithRetry = retryAtMs ? { ...meta, retryAtMs } : meta

  if (!creditsResult.ok && creditsResult.kind === 'auth') {
    return mapFailureResult(creditsResult, meta)
  }
  if (!keyResult.ok && keyResult.kind === 'auth') {
    return mapFailureResult(keyResult, meta)
  }
  // Only a 403 on /credits may fall back to /key; preserve 429 Retry-After and all other /credits failures.
  if (!creditsResult.ok && creditsResult.kind !== 'forbidden') {
    if (
      !keyResult.ok &&
      keyResult.kind === 'rate-limited' &&
      creditsResult.kind !== 'rate-limited'
    ) {
      return mapFailureResult(keyResult, metaWithRetry)
    }
    return mapFailureResult(creditsResult, metaWithRetry)
  }

  const credits = creditsResult.ok ? parseOpenRouterCreditsPayload(creditsResult.payload) : null
  if (creditsResult.ok && !credits) {
    return openRouterUsageFailure(
      'OpenRouter returned an invalid balance payload',
      'parse',
      'error',
      metaWithRetry
    )
  }
  const keyInfo = keyResult.ok ? parseOpenRouterKeyPayload(keyResult.payload) : null

  if (!credits && !keyInfo) {
    if (!keyResult.ok) {
      return mapFailureResult(keyResult, metaWithRetry)
    }
    return openRouterUsageFailure(
      'OpenRouter returned an invalid balance payload',
      'parse',
      'error',
      metaWithRetry
    )
  }

  const reading = buildOpenRouterUsageReading(credits, keyInfo)
  if (!reading) {
    // /credits returned 403 for a scoped key and /key has no spend limit; do not claim exhaustion.
    return openRouterUsageFailure(
      'This OpenRouter API key cannot read account credits and has no key budget limit.',
      'missing-scope',
      'unavailable',
      metaWithRetry
    )
  }

  return {
    provider: 'openrouter',
    session: null,
    weekly: null,
    monthly: null,
    prepaidBalance: reading.prepaidBalance,
    extraUsage: reading.extraUsage,
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'web',
      lastSuccessfulSource: 'web',
      credentialSource: meta.credentialSource,
      ...(retryAtMs ? { retryAtMs } : {})
    }
  }
}
