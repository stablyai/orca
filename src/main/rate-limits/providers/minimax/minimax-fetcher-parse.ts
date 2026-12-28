import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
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
  type MiniMaxUsageItem,
  type MiniMaxUsageSnapshot
} from './minimax-fetcher-data'

export type MiniMaxUsageResponse = {
  base_resp?: {
    status_code?: unknown
    status_msg?: unknown
  }
  model_remains?: MiniMaxUsageItem[]
}

// Expired MiniMax credentials return HTTP 200 with payload status_code 1004 (legacy) or
// 1016 "invalid api key" (China token_plan/remains_percent, also for bad cookies).
const MINIMAX_UNAUTHENTICATED_STATUS_CODES: ReadonlySet<unknown> = new Set([1004, 1016])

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
  if (response.ok) {
    return null
  }
  void response.body?.cancel().catch(() => {})
  logMiniMaxFetchFailure({
    transport: fetchResult.transport,
    responseStatus: response.status,
    cookieNames: fetchResult.cookieNames,
    requestHeaderNames: fetchResult.requestHeaderNames
  })
  return response.status === 401 || response.status === 403
    ? makeMiniMaxExpiredCredentialError(fetchResult)
    : makeMiniMaxError(`MiniMax usage fetch failed (${response.status})`, 'server')
}

function handleMiniMaxPayloadError(
  fetchResult: MiniMaxFetchResponse,
  payload: MiniMaxUsageResponse,
  cookie?: string
): ProviderRateLimits | null {
  const statusCode = payload.base_resp?.status_code
  if (statusCode === undefined || statusCode === 0) {
    return null
  }
  logMiniMaxFetchFailure({
    transport: fetchResult.transport,
    responseStatus: fetchResult.response.status,
    statusCode: !cookie || typeof statusCode === 'number' ? statusCode : undefined,
    statusMsg: !cookie
      ? payload.base_resp?.status_msg
      : typeof payload.base_resp?.status_msg === 'string'
        ? redactMiniMaxSecret(payload.base_resp.status_msg, cookie)
        : undefined,
    cookieNames: fetchResult.cookieNames,
    requestHeaderNames: fetchResult.requestHeaderNames
  })
  if (MINIMAX_UNAUTHENTICATED_STATUS_CODES.has(statusCode)) {
    return makeMiniMaxExpiredCredentialError(fetchResult)
  }
  const message =
    typeof payload.base_resp?.status_msg === 'string'
      ? payload.base_resp.status_msg
      : 'MiniMax returned an error'
  return makeMiniMaxError(redactMiniMaxSecret(message, cookie), 'usage-unavailable')
}

export async function parseMiniMaxUsageResponse(
  fetchResult: MiniMaxFetchResponse,
  models: MiniMaxModelList,
  maxBytes?: number,
  cookie?: string
): Promise<ProviderRateLimits> {
  const httpError = handleMiniMaxHttpError(fetchResult)
  if (httpError) {
    return httpError
  }
  let payload: MiniMaxUsageResponse
  try {
    const value: unknown = maxBytes
      ? await readFetchResponseJsonWithinLimit(fetchResult.response, maxBytes)
      : await fetchResult.response.json()
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return makeMiniMaxError('Invalid MiniMax usage response', 'parse')
    }
    payload = value
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid MiniMax usage response'
    return makeMiniMaxError(redactMiniMaxSecret(message, cookie), 'parse')
  }
  const payloadError = handleMiniMaxPayloadError(fetchResult, payload, cookie)
  if (payloadError) {
    return payloadError
  }
  // Non-array model_remains must become a parse failure, not a thrown .map/network error.
  const rawItems = Array.isArray(payload.model_remains) ? payload.model_remains : []
  const snapshots = rawItems
    .map(parseMiniMaxUsageItem)
    .filter((snapshot): snapshot is MiniMaxUsageSnapshot => snapshot !== null)
  const selected = selectMiniMaxSnapshot(snapshots, parseMiniMaxModels(models))
  if (!selected) {
    return makeMiniMaxError(
      'MiniMax usage data for the configured model was not found',
      'usage-unavailable'
    )
  }
  return {
    provider: 'minimax',
    session: selected.session,
    weekly: selected.weekly,
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: { source: 'web' }
  }
}
