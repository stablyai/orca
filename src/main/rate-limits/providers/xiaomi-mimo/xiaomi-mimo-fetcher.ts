import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import {
  fetchXiaomiMimoResponseWithCookie,
  normalizeXiaomiMimoCookieHeader,
  redactXiaomiMimoSecret,
  type XiaomiMimoFetchResponse
} from './xiaomi-mimo-request-context'
import {
  buildXiaomiMimoReading,
  handleXiaomiMimoHttpError,
  handleXiaomiMimoPayloadError,
  parseXiaomiMimoDetailPayload,
  parseXiaomiMimoUsagePayload
} from './xiaomi-mimo-fetcher-parse'
import {
  makeXiaomiMimoError,
  makeXiaomiMimoUnavailable,
  XIAOMI_MIMO_API_BASE,
  XIAOMI_MIMO_DETAIL_PATH,
  XIAOMI_MIMO_USAGE_PATH
} from './xiaomi-mimo-fetcher-data'

const API_TIMEOUT_MS = 15_000

export type FetchXiaomiMimoRateLimitsOptions = {
  cookie?: string
  signal?: AbortSignal
}

type XiaomiMimoJsonResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; error: ProviderRateLimits }

async function readXiaomiMimoJson(
  fetchResult: XiaomiMimoFetchResponse
): Promise<XiaomiMimoJsonResult> {
  let value: unknown
  try {
    value = await fetchResult.response.json()
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid Xiaomi MiMo usage response'
    return { ok: false, error: makeXiaomiMimoError(redactXiaomiMimoSecret(message), 'parse') }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {
      ok: false,
      error: makeXiaomiMimoError('Invalid Xiaomi MiMo usage response', 'parse')
    }
  }
  return { ok: true, payload: value as Record<string, unknown> }
}

/** Fetches one endpoint and turns transport, HTTP, and payload failures into a reading. */
async function fetchXiaomiMimoJson(args: {
  cookie: string
  path: string
  signal: AbortSignal | undefined
}): Promise<XiaomiMimoJsonResult> {
  let fetchResult: XiaomiMimoFetchResponse
  try {
    fetchResult = await fetchXiaomiMimoResponseWithCookie({
      cookie: args.cookie,
      url: `${XIAOMI_MIMO_API_BASE}${args.path}`,
      signal: abortSignalWithTimeout(args.signal, API_TIMEOUT_MS)
    })
  } catch (error) {
    if (args.signal?.aborted) {
      return {
        ok: false,
        error: makeXiaomiMimoUnavailable('Xiaomi MiMo usage request cancelled')
      }
    }
    const message = error instanceof Error ? error.message : 'Unknown Xiaomi MiMo usage error'
    return {
      ok: false,
      error: makeXiaomiMimoError(redactXiaomiMimoSecret(message), 'network')
    }
  }
  const httpError = handleXiaomiMimoHttpError(fetchResult)
  if (httpError) {
    return { ok: false, error: httpError }
  }
  const json = await readXiaomiMimoJson(fetchResult)
  if (!json.ok) {
    return json
  }
  const payloadError = handleXiaomiMimoPayloadError(fetchResult, json.payload)
  if (payloadError) {
    return { ok: false, error: payloadError }
  }
  return json
}

export async function fetchXiaomiMimoRateLimits(
  options: FetchXiaomiMimoRateLimitsOptions
): Promise<ProviderRateLimits> {
  if (options.signal?.aborted) {
    return makeXiaomiMimoUnavailable('Xiaomi MiMo usage request cancelled')
  }
  const cookie = normalizeXiaomiMimoCookieHeader(options.cookie?.trim() ?? '')
  if (!cookie) {
    return makeXiaomiMimoUnavailable('Xiaomi MiMo session cookie not configured')
  }
  const usage = await fetchXiaomiMimoJson({
    cookie,
    path: XIAOMI_MIMO_USAGE_PATH,
    signal: options.signal
  })
  if (!usage.ok) {
    return usage.error
  }
  // The plan period end only labels the reset countdown, so a failed detail read still shows usage.
  const detail = await fetchXiaomiMimoJson({
    cookie,
    path: XIAOMI_MIMO_DETAIL_PATH,
    signal: options.signal
  })
  return buildXiaomiMimoReading(
    parseXiaomiMimoUsagePayload(usage.payload),
    detail.ok ? parseXiaomiMimoDetailPayload(detail.payload) : null
  )
}
