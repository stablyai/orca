import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { MiniMaxEndpoint } from '../../../../shared/settings/global-settings-types'
import {
  extractMiniMaxCookieValue,
  fetchMiniMaxWithApiKey,
  fetchMiniMaxWithManualCookieHeader,
  fetchMiniMaxWithSessionCookieJar,
  getMiniMaxEndpointUrls,
  getUniqueMiniMaxCookieNames,
  makeMiniMaxRequestHeaders,
  MINIMAX_API_KEY_TIMEOUT_MS,
  normalizeMiniMaxCookieHeader,
  redactMiniMaxSecret,
  type MiniMaxFetchResponse
} from './minimax-request-context'
import { parseMiniMaxUsageResponse } from './minimax-fetcher-parse'
import {
  makeMiniMaxError,
  makeMiniMaxUnavailable,
  type MiniMaxModelList
} from './minimax-fetcher-data'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'

const API_TIMEOUT_MS = 15_000

export type FetchMiniMaxRateLimitsOptions = {
  cookie?: string
  groupId?: string | null
  models?: MiniMaxModelList
  endpoint?: string
  endpointMode?: MiniMaxEndpoint
  apiKey?: string | null
  signal?: AbortSignal
}

async function fetchMiniMaxResponseWithCookie(args: {
  cookie: string
  endpoint: string
  groupId: string | null
  endpointMode: MiniMaxEndpoint
  signal: AbortSignal
}): Promise<MiniMaxFetchResponse> {
  try {
    return await fetchMiniMaxWithSessionCookieJar(args)
  } catch (sessionFetchError) {
    if (args.signal.aborted) {
      throw sessionFetchError
    }
    const message =
      sessionFetchError instanceof Error ? sessionFetchError.message : String(sessionFetchError)
    console.warn(
      '[minimax] session cookie jar fetch failed; falling back to manual Cookie header',
      {
        error: redactMiniMaxSecret(message),
        cookieNames: getUniqueMiniMaxCookieNames(args.cookie),
        requestHeaderNames: Object.keys(
          makeMiniMaxRequestHeaders(args.groupId, args.endpointMode, args.endpoint)
        )
      }
    )
    return await fetchMiniMaxWithManualCookieHeader(args)
  }
}

async function fetchMiniMaxAcrossEndpoints(
  endpoints: readonly string[],
  parentSignal: AbortSignal | undefined,
  totalTimeoutMs: number,
  attempt: (endpoint: string, signal: AbortSignal) => Promise<ProviderRateLimits>
): Promise<ProviderRateLimits> {
  const deadline = Date.now() + totalTimeoutMs
  let primaryResult: ProviderRateLimits | null = null
  for (let index = 0; index < endpoints.length; index += 1) {
    if (parentSignal?.aborted) {
      break
    }
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      break
    }
    // Split remaining budget across attempts so a stalled primary host still leaves room for fallback.
    const remainingAttempts = endpoints.length - index
    const attemptTimeoutMs =
      remainingAttempts > 1 ? Math.max(1, Math.floor(remainingMs / remainingAttempts)) : remainingMs
    const attemptSignal = abortSignalWithTimeout(parentSignal, attemptTimeoutMs)
    const result = await attempt(endpoints[index], attemptSignal)
    if (result.status === 'ok') {
      return result
    }
    primaryResult ??= result
    if (parentSignal?.aborted) {
      break
    }
  }
  return primaryResult ?? makeMiniMaxUnavailable('MiniMax usage request cancelled')
}

export async function fetchMiniMaxRateLimits(
  options: FetchMiniMaxRateLimitsOptions
): Promise<ProviderRateLimits> {
  if (options.signal?.aborted) {
    return makeMiniMaxUnavailable('MiniMax usage request cancelled')
  }
  const rawCookie = options.cookie?.trim() ?? ''
  const rawApiKey = options.apiKey?.trim() ?? ''
  const endpointMode: MiniMaxEndpoint = options.endpointMode ?? 'overseas'
  const useApiKey = rawApiKey.length > 0
  const endpoints = options.endpoint
    ? [options.endpoint]
    : getMiniMaxEndpointUrls(endpointMode, useApiKey ? 'api-key' : 'session-cookie')

  if (useApiKey) {
    return await fetchMiniMaxAcrossEndpoints(
      endpoints,
      options.signal,
      MINIMAX_API_KEY_TIMEOUT_MS,
      (endpoint, signal) =>
        fetchMiniMaxWithApiKeyFlow({
          apiKey: rawApiKey,
          endpoint,
          models: options.models,
          signal
        })
    )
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
  const groupId =
    options.groupId?.trim() || extractMiniMaxCookieValue(cookie, 'minimax_group_id_v2')
  return await fetchMiniMaxAcrossEndpoints(
    endpoints,
    options.signal,
    API_TIMEOUT_MS,
    async (endpoint, signal) => {
      try {
        const fetchResult = await fetchMiniMaxResponseWithCookie({
          cookie,
          endpoint,
          groupId,
          endpointMode,
          signal
        })
        return await parseMiniMaxUsageResponse(fetchResult, options.models)
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown MiniMax usage error'
        return makeMiniMaxError(redactMiniMaxSecret(message), 'network')
      }
    }
  )
}

async function fetchMiniMaxWithApiKeyFlow(args: {
  apiKey: string
  endpoint: string
  models: MiniMaxModelList
  signal: AbortSignal
}): Promise<ProviderRateLimits> {
  try {
    const fetchResult = await fetchMiniMaxWithApiKey({
      apiKey: args.apiKey,
      endpoint: args.endpoint,
      signal: args.signal
    })
    return await parseMiniMaxUsageResponse(fetchResult, args.models)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown MiniMax API key error'
    return makeMiniMaxError(redactMiniMaxSecret(message), 'network')
  }
}
