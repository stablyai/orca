import { cookieLimitReader } from '../../cookie-limit-reader'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { MiniMaxEndpoint } from '#shared/settings/global-settings-types'
import { errorMessage } from '#shared/errors/error-message'
import {
  extractMiniMaxCookieValue,
  fetchMiniMaxWithApiKey,
  fetchMiniMaxWithCookie,
  getMiniMaxCookieEndpointUrls,
  getMiniMaxEndpointUrl,
  getUniqueMiniMaxCookieNames,
  makeMiniMaxRequestHeaders,
  MINIMAX_API_KEY_TIMEOUT_MS,
  normalizeMiniMaxCookieHeader,
  redactMiniMaxSecret,
  type MiniMaxFetchResponse
} from './minimax-request-context'
import { fetchMiniMaxBalance } from './minimax-balance'
import { parseMiniMaxUsageResponse } from './minimax-fetcher-parse'
import {
  makeMiniMaxError,
  makeMiniMaxUnavailable,
  type MiniMaxModelList
} from './minimax-fetcher-data'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'

const API_TIMEOUT_MS = 15_000
const CN_COOKIE_PRIMARY_MAX_TIMEOUT_MS = 7_500

export type FetchMiniMaxRateLimitsOptions = {
  cookie?: string
  groupId?: string | null
  models?: MiniMaxModelList
  endpoint?: string
  endpointMode?: MiniMaxEndpoint
  apiKey?: string | null
  signal?: AbortSignal
  partition?: string
}

async function fetchMiniMaxResponseWithCookie(args: {
  cookie: string
  endpoint: string
  groupId: string | null
  signal: AbortSignal
  partition?: string
}): Promise<MiniMaxFetchResponse> {
  try {
    return await fetchMiniMaxWithCookie(args, 'session-cookie-jar')
  } catch (sessionFetchError) {
    if (args.signal.aborted) {
      throw sessionFetchError
    }
    const message = errorMessage(sessionFetchError)
    console.warn(
      '[minimax] session cookie jar fetch failed; falling back to manual Cookie header',
      {
        error: redactMiniMaxSecret(message, args.partition ? args.cookie : undefined),
        cookieNames: getUniqueMiniMaxCookieNames(args.cookie),
        requestHeaderNames: Object.keys(makeMiniMaxRequestHeaders(args.groupId, args.endpoint))
      }
    )
    return await fetchMiniMaxWithCookie(args, 'manual-cookie-header')
  }
}

async function fetchMiniMaxAcrossEndpoints(
  endpoints: readonly string[],
  parentSignal: AbortSignal | undefined,
  attempt: (endpoint: string, signal: AbortSignal) => Promise<ProviderRateLimits>
): Promise<ProviderRateLimits> {
  const deadline = performance.now() + API_TIMEOUT_MS
  let staleResult: ProviderRateLimits | null = null
  let staleCount = 0
  let lastFailure: ProviderRateLimits | null = null
  for (let index = 0; index < endpoints.length; index += 1) {
    if (parentSignal?.aborted) {
      break
    }
    const remainingMs = deadline - performance.now()
    if (remainingMs <= 0) {
      break
    }
    const attemptTimeoutMs = Math.max(
      1,
      Math.floor(
        index < endpoints.length - 1
          ? Math.min(CN_COOKIE_PRIMARY_MAX_TIMEOUT_MS, remainingMs)
          : remainingMs
      )
    )
    const attemptSignal = abortSignalWithTimeout(parentSignal, attemptTimeoutMs)
    const result = await attempt(endpoints[index], attemptSignal)
    if (result.status === 'ok') {
      return result
    }
    if (result.usageMetadata?.failureKind === 'stale-token') {
      staleResult ??= result
      staleCount += 1
    } else {
      lastFailure = result
    }
  }
  // Blame the credential only when every host rejected it; a fallback outage must not flag a working cookie.
  if (lastFailure) {
    return lastFailure
  }
  return staleResult && staleCount === endpoints.length
    ? staleResult
    : makeMiniMaxUnavailable('MiniMax usage request cancelled')
}

export async function fetchMiniMaxRateLimits(
  options: FetchMiniMaxRateLimitsOptions
): Promise<ProviderRateLimits> {
  if (options.signal?.aborted) {
    return makeMiniMaxUnavailable('MiniMax usage request cancelled')
  }
  const rawCookie = options.cookie?.trim() ?? ''
  const rawApiKey = options.apiKey?.trim() ?? ''
  const isPayAsYouGo = rawApiKey.startsWith('sk-api-')
  const endpointMode: MiniMaxEndpoint = options.endpointMode ?? 'overseas'
  const adminKey = (
    endpointMode === 'cn' ? process.env.MINIMAX_CN_ADMIN_API_KEY : process.env.MINIMAX_ADMIN_API_KEY
  )?.trim()
  if (adminKey && (isPayAsYouGo || (!rawApiKey && !rawCookie))) {
    const adminBalance = await fetchMiniMaxBalance(adminKey, endpointMode, options.signal, 'admin')
    if (
      adminBalance.status === 'ok' ||
      !isPayAsYouGo ||
      options.signal?.aborted ||
      adminBalance.usageMetadata?.failureKind === 'rate-limited'
    ) {
      return adminBalance
    }
    const balance = await fetchMiniMaxBalance(rawApiKey, endpointMode, options.signal)
    if (balance.prepaidBalance) {
      balance.prepaidBalance.billing = null
    }
    return balance
  }
  if (isPayAsYouGo) {
    return await fetchMiniMaxBalance(rawApiKey, endpointMode, options.signal)
  }
  if (rawApiKey) {
    return await fetchMiniMaxWithApiKeyFlow({
      apiKey: rawApiKey,
      endpoint: options.endpoint ?? getMiniMaxEndpointUrl(endpointMode),
      models: options.models,
      signal: options.signal
    })
  }

  if (!rawCookie) {
    return makeMiniMaxUnavailable('MiniMax session cookie not configured')
  }
  const cookie = normalizeMiniMaxCookieHeader(rawCookie)
  if (!extractMiniMaxCookieValue(cookie, '_token')) {
    return makeMiniMaxError(
      'MiniMax auth cookie not found — paste a Cookie header with _token',
      'missing-credentials'
    )
  }
  if (cookieLimitReader) {
    const { groupId, models, signal } = options
    return cookieLimitReader(
      { provider: 'minimax', cookie: options.cookie ?? '', groupId, models, endpointMode },
      signal
    ).catch(() => {
      const message =
        signal?.reason instanceof Error ? signal.reason.message : 'MiniMax usage request failed'
      return makeMiniMaxError(redactMiniMaxSecret(message, cookie), 'network')
    })
  }
  const groupId =
    options.groupId?.trim() || extractMiniMaxCookieValue(cookie, 'minimax_group_id_v2')
  const endpoints = options.endpoint
    ? [options.endpoint]
    : getMiniMaxCookieEndpointUrls(endpointMode)
  return await fetchMiniMaxAcrossEndpoints(endpoints, options.signal, async (endpoint, signal) => {
    try {
      const fetchResult = await fetchMiniMaxResponseWithCookie({
        cookie,
        endpoint,
        groupId,
        partition: options.partition,
        signal
      })
      return await parseMiniMaxUsageResponse(
        fetchResult,
        options.models,
        options.partition ? cookie : undefined
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown MiniMax usage error'
      return makeMiniMaxError(
        redactMiniMaxSecret(message, options.partition ? cookie : undefined),
        'network'
      )
    }
  })
}

async function fetchMiniMaxWithApiKeyFlow(args: {
  apiKey: string
  endpoint: string
  models: MiniMaxModelList
  signal?: AbortSignal
}): Promise<ProviderRateLimits> {
  try {
    const fetchResult = await fetchMiniMaxWithApiKey({
      apiKey: args.apiKey,
      endpoint: args.endpoint,
      signal: abortSignalWithTimeout(args.signal, MINIMAX_API_KEY_TIMEOUT_MS)
    })
    return await parseMiniMaxUsageResponse(fetchResult, args.models)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown MiniMax API key error'
    return makeMiniMaxError(redactMiniMaxSecret(message), 'network')
  }
}
