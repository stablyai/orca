import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  logMiniMaxFetchFailure,
  redactMiniMaxSecret,
  type MiniMaxFetchResponse
} from './minimax-request-context'
import {
  makeMiniMaxError,
  parseMiniMaxModels,
  parseMiniMaxUsageItem,
  selectMiniMaxSnapshot,
  type MiniMaxModelList,
  type MiniMaxUsageSnapshot
} from './minimax-fetcher-data'

export type MiniMaxUsageResponse = {
  base_resp?: {
    status_code?: unknown
    status_msg?: unknown
  }
  model_remains?: {
    model_name?: unknown
    current_interval_remaining_percent?: unknown
    start_time?: unknown
    end_time?: unknown
    remains_time?: unknown
    current_weekly_remaining_percent?: unknown
    weekly_remains_time?: unknown
    weekly_boost_permille?: unknown
  }[]
}

// Expired MiniMax credentials return HTTP 200 with payload status_code 1004.
const MINIMAX_UNAUTHENTICATED_STATUS_CODE = 1004

function makeMiniMaxExpiredCredentialError(fetchResult: MiniMaxFetchResponse): ProviderRateLimits {
  const usesApiKey = fetchResult.transport === 'api-key'
  return makeMiniMaxError(
    `MiniMax ${usesApiKey ? 'API key' : 'session cookie'} expired. Replace it in Settings.`,
    'stale-token',
    usesApiKey ? 'api-key' : 'session-cookie'
  )
}

function handleMiniMaxHttpError(fetchResult: MiniMaxFetchResponse): ProviderRateLimits | null {
  const { response } = fetchResult
  if (response.status === 401 || response.status === 403) {
    logMiniMaxFetchFailure({
      transport: fetchResult.transport,
      responseStatus: response.status,
      cookieNames: fetchResult.cookieNames,
      requestHeaderNames: fetchResult.requestHeaderNames
    })
    return makeMiniMaxExpiredCredentialError(fetchResult)
  }
  if (!response.ok) {
    logMiniMaxFetchFailure({
      transport: fetchResult.transport,
      responseStatus: response.status,
      cookieNames: fetchResult.cookieNames,
      requestHeaderNames: fetchResult.requestHeaderNames
    })
    return makeMiniMaxError(`MiniMax usage fetch failed (${response.status})`, 'server')
  }
  return null
}

function handleMiniMaxPayloadError(
  fetchResult: MiniMaxFetchResponse,
  payload: MiniMaxUsageResponse
): ProviderRateLimits | null {
  const statusCode = payload.base_resp?.status_code
  if (statusCode === undefined || statusCode === 0) {
    return null
  }
  logMiniMaxFetchFailure({
    transport: fetchResult.transport,
    responseStatus: fetchResult.response.status,
    statusCode,
    statusMsg: payload.base_resp?.status_msg,
    cookieNames: fetchResult.cookieNames,
    requestHeaderNames: fetchResult.requestHeaderNames
  })
  if (statusCode === MINIMAX_UNAUTHENTICATED_STATUS_CODE) {
    return makeMiniMaxExpiredCredentialError(fetchResult)
  }
  const message =
    typeof payload.base_resp?.status_msg === 'string'
      ? payload.base_resp.status_msg
      : 'MiniMax returned an error'
  return makeMiniMaxError(redactMiniMaxSecret(message), 'usage-unavailable')
}

export async function parseMiniMaxUsageResponse(
  fetchResult: MiniMaxFetchResponse,
  models: MiniMaxModelList
): Promise<ProviderRateLimits> {
  const httpError = handleMiniMaxHttpError(fetchResult)
  if (httpError) {
    return httpError
  }
  let payload: MiniMaxUsageResponse
  try {
    const value: unknown = await fetchResult.response.json()
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return makeMiniMaxError('Invalid MiniMax usage response', 'parse')
    }
    payload = value
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid MiniMax usage response'
    return makeMiniMaxError(redactMiniMaxSecret(message), 'parse')
  }
  const payloadError = handleMiniMaxPayloadError(fetchResult, payload)
  if (payloadError) {
    return payloadError
  }
  // Non-array model_remains must become a parse failure, not a thrown .map/network error.
  const rawItems = Array.isArray(payload.model_remains) ? payload.model_remains : []
  const snapshots = rawItems
    .map(parseMiniMaxUsageItem)
    .filter((snapshot): snapshot is MiniMaxUsageSnapshot => snapshot !== null)
  const preferred = parseMiniMaxModels(models)
  const selected =
    selectMiniMaxSnapshot(
      snapshots.filter((snapshot) => snapshot.session),
      preferred
    ) ?? selectMiniMaxSnapshot(snapshots, preferred)
  const weeklyBuckets = snapshots.flatMap(({ modelName, weekly }) =>
    weekly ? [{ name: modelName, ...weekly }] : []
  )
  if (!selected && !weeklyBuckets.length) {
    return makeMiniMaxError(
      'MiniMax usage data for the configured model was not found',
      'usage-unavailable'
    )
  }
  return {
    provider: 'minimax',
    session: selected?.session ?? null,
    weekly: selected?.weekly ?? null,
    ...(weeklyBuckets.length ? { weeklyBuckets } : {}),
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: { source: 'web' }
  }
}
