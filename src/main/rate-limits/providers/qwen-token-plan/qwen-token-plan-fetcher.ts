import { randomUUID } from 'node:crypto'
import {
  QWEN_TOKEN_PLAN_SITES,
  type QwenTokenPlanSite
} from '../../../../shared/agent-accounts/usage-credentials/qwen-token-plan-sites'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  readFetchResponseJsonWithinLimit,
  readFetchResponseTextWithinLimit
} from '../../../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../../../network/http-client'
import { readQwenTokenPlanCookieValue } from '../../../qwen-token-plan/qwen-token-plan-cookie-header'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import {
  isAllowedQwenTokenPlanUrl,
  qwenTokenPlanGatewayUrl,
  qwenTokenPlanUserInfoUrl,
  QWEN_TOKEN_PLAN_ACTION,
  QWEN_TOKEN_PLAN_PRODUCT,
  QWEN_TOKEN_PLAN_SUBSCRIPTION_API,
  QWEN_TOKEN_PLAN_USAGE_API
} from './qwen-token-plan-endpoints'
import {
  mapQwenTokenPlanUsage,
  readQwenTokenPlanGatewayData,
  readQwenTokenPlanSecToken
} from './qwen-token-plan-response'

const REQUEST_TIMEOUT_MS = 20_000
const MAX_RESPONSE_BYTES = 262_144
const SIGNED_OUT_MESSAGE =
  'QwenCloud session expired. Sign in at home.qwencloud.com and paste a fresh Cookie header.'
// The console gateway answers browsers only.
const BROWSER_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0'

class QwenTokenPlanRequestFailure extends Error {
  constructor(readonly result: ProviderRateLimits) {
    super(result.error ?? 'QwenCloud Token Plan request failed')
  }
}

export function qwenTokenPlanFailure(
  error: string | null,
  failureKind: UsageRateLimitFailureKind,
  status: 'error' | 'unavailable' = 'error',
  retryAtMs?: number
): ProviderRateLimits {
  return {
    provider: 'qwen-token-plan',
    session: null,
    weekly: null,
    monthly: null,
    creditUsage: null,
    updatedAt: Date.now(),
    error,
    status,
    usageMetadata: {
      source: 'web',
      failureKind,
      credentialSource: 'cookie',
      ...(retryAtMs ? { retryAtMs } : {})
    }
  }
}

function isRefusedRedirect(error: unknown): boolean {
  // Node wraps it as `fetch failed` with the redirect wording in `cause`.
  const cause = error instanceof Error ? error.cause : null
  return [error, cause].some((e) => e instanceof Error && /redirect/i.test(e.message))
}

async function send(url: string, init: RequestInit, site: QwenTokenPlanSite): Promise<Response> {
  if (!isAllowedQwenTokenPlanUrl(url, site)) {
    throw new QwenTokenPlanRequestFailure(
      qwenTokenPlanFailure('QwenCloud Token Plan endpoint is not allowed', 'parse')
    )
  }
  let response: Response
  try {
    response = await getMainHttpClient().fetch(url, {
      ...init,
      redirect: 'error',
      credentials: 'omit'
    })
  } catch (error) {
    // A refused redirect is how the console answers a signed-out session.
    if (isRefusedRedirect(error)) {
      throw new QwenTokenPlanRequestFailure(qwenTokenPlanFailure(SIGNED_OUT_MESSAGE, 'stale-token'))
    }
    throw new QwenTokenPlanRequestFailure(
      qwenTokenPlanFailure(
        init.signal?.aborted
          ? 'QwenCloud Token Plan request timed out'
          : 'QwenCloud Token Plan request failed',
        'network'
      )
    )
  }
  if (response.ok) {
    return response
  }
  const retryAfterMs =
    response.status === 429 ? parseUsageRetryAfterMs(response.headers.get('retry-after')) : null
  await response.body?.cancel().catch(() => undefined)
  if (response.status === 401 || response.status === 403) {
    throw new QwenTokenPlanRequestFailure(qwenTokenPlanFailure(SIGNED_OUT_MESSAGE, 'stale-token'))
  }
  if (response.status === 429) {
    throw new QwenTokenPlanRequestFailure(
      qwenTokenPlanFailure(
        'QwenCloud Token Plan request was rate-limited',
        'rate-limited',
        'error',
        retryAfterMs ? Date.now() + retryAfterMs : undefined
      )
    )
  }
  throw new QwenTokenPlanRequestFailure(
    qwenTokenPlanFailure(`QwenCloud console returned HTTP ${response.status}`, 'server')
  )
}

async function readSecToken(
  cookie: string,
  site: QwenTokenPlanSite,
  signal: AbortSignal
): Promise<string> {
  const response = await send(
    qwenTokenPlanUserInfoUrl(site),
    { method: 'GET', headers: { Cookie: cookie, 'User-Agent': BROWSER_USER_AGENT }, signal },
    site
  )
  let token: string | null
  try {
    token = readQwenTokenPlanSecToken(
      await readFetchResponseTextWithinLimit(response, MAX_RESPONSE_BYTES)
    )
  } catch {
    throw new QwenTokenPlanRequestFailure(
      qwenTokenPlanFailure('QwenCloud returned an invalid console response', 'parse')
    )
  }
  if (!token) {
    throw new QwenTokenPlanRequestFailure(qwenTokenPlanFailure(SIGNED_OUT_MESSAGE, 'stale-token'))
  }
  return token
}

async function callGateway(
  api: string,
  data: Record<string, unknown>,
  args: { cookie: string; secToken: string; site: QwenTokenPlanSite; signal: AbortSignal }
): Promise<Record<string, unknown>> {
  const { cookie, secToken, site, signal } = args
  const config = QWEN_TOKEN_PLAN_SITES[site]
  const anonymousId = readQwenTokenPlanCookieValue(cookie, 'cna')
  const cornerstoneParam = {
    feTraceId: randomUUID(),
    feURL: config.dashboardUrl,
    protocol: 'V2',
    console: 'ONE_CONSOLE',
    productCode: 'p_efm',
    domain: config.consoleHost,
    consoleSite: config.consoleSite,
    userNickName: '',
    userPrincipalName: '',
    xsp_lang: 'en-US',
    ...(anonymousId ? { 'X-Anonymous-Id': anonymousId } : {})
  }
  const headers: Record<string, string> = {
    Cookie: cookie,
    'User-Agent': BROWSER_USER_AGENT,
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json, text/plain, */*',
    Origin: `https://${config.consoleHost}`,
    Referer: config.dashboardUrl,
    'X-Requested-With': 'XMLHttpRequest'
  }
  const csrf =
    readQwenTokenPlanCookieValue(cookie, 'login_aliyunid_csrf') ??
    readQwenTokenPlanCookieValue(cookie, 'csrf')
  if (csrf) {
    headers['x-xsrf-token'] = csrf
    headers['x-csrf-token'] = csrf
  }
  const body = new URLSearchParams({
    product: QWEN_TOKEN_PLAN_PRODUCT,
    action: QWEN_TOKEN_PLAN_ACTION,
    sec_token: secToken,
    region: config.region,
    language: 'en-US',
    params: JSON.stringify({ Api: api, V: '1.0', Data: { ...data, cornerstoneParam } })
  })
  const response = await send(
    qwenTokenPlanGatewayUrl(site, api),
    { method: 'POST', headers, body, signal },
    site
  )
  let payload: unknown
  try {
    payload = await readFetchResponseJsonWithinLimit<unknown>(response, MAX_RESPONSE_BYTES)
  } catch {
    throw new QwenTokenPlanRequestFailure(
      qwenTokenPlanFailure('QwenCloud returned an invalid usage payload', 'parse')
    )
  }
  const result = readQwenTokenPlanGatewayData(payload)
  if (result.kind === 'ok') {
    return result.data
  }
  throw new QwenTokenPlanRequestFailure(
    result.kind === 'signed-out'
      ? qwenTokenPlanFailure(SIGNED_OUT_MESSAGE, 'stale-token')
      : qwenTokenPlanFailure('QwenCloud returned an invalid usage payload', 'parse')
  )
}

export async function fetchQwenTokenPlanUsage(
  cookie: string | null,
  site: QwenTokenPlanSite,
  signal?: AbortSignal
): Promise<ProviderRateLimits> {
  if (!cookie) {
    return qwenTokenPlanFailure(null, 'missing-credentials', 'unavailable')
  }
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const secToken = await readSecToken(cookie, site, requestSignal)
    const args = { cookie, secToken, site, signal: requestSignal }
    const usage = await callGateway(QWEN_TOKEN_PLAN_USAGE_API, {}, args)
    // The plan name is optional; a failed subscription call must not hide the usage.
    const subscription = await callGateway(
      QWEN_TOKEN_PLAN_SUBSCRIPTION_API,
      { commodityCode: QWEN_TOKEN_PLAN_SITES[site].commodityCode },
      args
    ).catch(() => null)
    const reading = mapQwenTokenPlanUsage(usage, subscription)
    if (!reading) {
      return qwenTokenPlanFailure('QwenCloud returned no monthly usage figures', 'parse')
    }
    return {
      provider: 'qwen-token-plan',
      session: null,
      weekly: null,
      monthly: reading.monthly,
      creditUsage: reading.creditUsage,
      planType: reading.planType,
      updatedAt: Date.now(),
      error: null,
      status: 'ok',
      usageMetadata: { source: 'web', lastSuccessfulSource: 'web', credentialSource: 'cookie' }
    }
  } catch (error) {
    if (error instanceof QwenTokenPlanRequestFailure) {
      return error.result
    }
    return qwenTokenPlanFailure('QwenCloud Token Plan request failed', 'network')
  }
}
