import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  logXiaomiMimoFetchFailure,
  redactXiaomiMimoSecret,
  type XiaomiMimoFetchResponse
} from './xiaomi-mimo-request-context'
import {
  makeXiaomiMimoError,
  parseXiaomiMimoPlanWindow,
  parseXiaomiMimoSessionWindow,
  type XiaomiMimoDetailPayload,
  type XiaomiMimoUsagePayload
} from './xiaomi-mimo-fetcher-data'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The console wraps every payload in {code, data}; only the shape matters here. */
export function parseXiaomiMimoUsagePayload(value: unknown): XiaomiMimoUsagePayload | null {
  return isRecord(value) ? (value as XiaomiMimoUsagePayload) : null
}

export function parseXiaomiMimoDetailPayload(value: unknown): XiaomiMimoDetailPayload | null {
  return isRecord(value) ? (value as XiaomiMimoDetailPayload) : null
}

export function makeXiaomiMimoExpiredCredentialError(): ProviderRateLimits {
  return makeXiaomiMimoError(
    'Xiaomi MiMo session cookie expired. Replace it in Settings.',
    'stale-token',
    'session-cookie'
  )
}

/** A 401/403 means the console rejected the cookie, not that the service is down. */
export function handleXiaomiMimoHttpError(
  fetchResult: XiaomiMimoFetchResponse
): ProviderRateLimits | null {
  const { response } = fetchResult
  if (response.ok) {
    return null
  }
  void response.body?.cancel().catch(() => {})
  logXiaomiMimoFetchFailure({
    transport: fetchResult.transport,
    responseStatus: response.status,
    cookieNames: fetchResult.cookieNames,
    requestHeaderNames: fetchResult.requestHeaderNames
  })
  return response.status === 401 || response.status === 403
    ? makeXiaomiMimoExpiredCredentialError()
    : makeXiaomiMimoError(`Xiaomi MiMo usage fetch failed (${response.status})`, 'server')
}

/** The API reports failures in the payload with HTTP 200; code 0 means success. */
export function handleXiaomiMimoPayloadError(
  fetchResult: XiaomiMimoFetchResponse,
  payload: { code?: unknown; message?: unknown; msg?: unknown }
): ProviderRateLimits | null {
  const code = payload.code
  if (code === undefined || code === null || code === 0) {
    return null
  }
  logXiaomiMimoFetchFailure({
    transport: fetchResult.transport,
    responseStatus: fetchResult.response.status,
    payloadCode: code,
    payloadMessage: payload.message ?? payload.msg,
    cookieNames: fetchResult.cookieNames,
    requestHeaderNames: fetchResult.requestHeaderNames
  })
  const message =
    typeof payload.message === 'string'
      ? payload.message
      : typeof payload.msg === 'string'
        ? payload.msg
        : 'Xiaomi MiMo returned an error'
  return makeXiaomiMimoError(redactXiaomiMimoSecret(message), 'usage-unavailable')
}

/** The session bar is the month bucket; the plan bar is the plan total and its period end. */
export function buildXiaomiMimoReading(
  usage: XiaomiMimoUsagePayload | null,
  detail: XiaomiMimoDetailPayload | null
): ProviderRateLimits {
  const session = parseXiaomiMimoSessionWindow(usage)
  const weekly = parseXiaomiMimoPlanWindow(usage, detail)
  if (!session && !weekly) {
    return makeXiaomiMimoError('Xiaomi MiMo usage data was not found', 'usage-unavailable')
  }
  return {
    provider: 'xiaomi-mimo',
    session,
    weekly,
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: { source: 'web' }
  }
}
