import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  ensureElectronProxyFromEnvironment,
  isProxySessionApplicationReady
} from '../../../network/proxy-settings'
import { getMainHttpClient } from '../../../network/http-client'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import {
  ClaudeUsageRequestError,
  createOAuthUsageError,
  OAuthUsageError
} from './claude-oauth-usage-error'
import { mapClaudeUsageWindow, type ClaudeUsageWindowInput } from './claude-usage-window'
import { abortedClaudeRateLimitResult } from './claude-usage-result'
import { readClaudeSettingsProxy } from './claude-settings-proxy'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import {
  mapClaudeExtraUsage,
  mapClaudeSpendLimitWindow,
  type ClaudeOAuthExtraUsage,
  type ClaudeOAuthSpend
} from './claude-usage-credits'

export const PROXY_NOT_SETTLED = 'ProxyNotSettledError'
const OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const API_TIMEOUT_MS = 10_000

type OAuthUsageLimit = {
  kind?: string
  percent?: number
  resets_at?: string | number
  is_active?: boolean
  scope?: { model?: { display_name?: string } | null } | null
}

type OAuthUsageResponse = {
  five_hour?: ClaudeUsageWindowInput
  seven_day?: ClaudeUsageWindowInput
  fable_weekly?: ClaudeUsageWindowInput
  fable_seven_day?: ClaudeUsageWindowInput
  seven_day_fable?: ClaudeUsageWindowInput
  spend?: ClaudeOAuthSpend
  extra_usage?: ClaudeOAuthExtraUsage
  limits?: OAuthUsageLimit[] | null
}

async function ensureProxyFromEnvironment(probeUrl = OAUTH_USAGE_URL): Promise<void> {
  await ensureElectronProxyFromEnvironment({
    probeUrl
  }).catch(() => {})
}

function mapFableWeeklyWindow(data: OAuthUsageResponse): RateLimitWindow | null {
  const scoped = Array.isArray(data.limits)
    ? data.limits.find(
        (limit) =>
          limit?.kind === 'weekly_scoped' &&
          Number.isFinite(limit.percent) &&
          limit.scope?.model?.display_name?.trim().toLowerCase() === 'fable'
      )
    : undefined
  return (
    mapClaudeUsageWindow(
      scoped ? { used_percentage: scoped.percent, resets_at: scoped.resets_at } : undefined,
      10080
    ) ??
    mapClaudeUsageWindow(data.fable_weekly, 10080) ??
    mapClaudeUsageWindow(data.fable_seven_day, 10080) ??
    mapClaudeUsageWindow(data.seven_day_fable, 10080)
  )
}

type ClaudeOAuthRequestOptions = {
  method?: 'GET' | 'POST'
  body?: string
  timeoutMs?: number
  userAgent?: string
  /** Keeps an optional side lookup's failure from blocking the account's usage requests. */
  skipProxyBackoff?: boolean
  /** Optional lookups never start proxy preparation: they throw PROXY_NOT_SETTLED unless the app-wide policy is already settled. */
  requireSettledProxy?: boolean
  shouldAbortBeforeSend?: () => boolean
  onBeforeDispatch?: () => void
}

function oauthRequestInit(
  token: string,
  options: ClaudeOAuthRequestOptions,
  signal: AbortSignal | undefined,
  timeoutMs: number
): RequestInit {
  return {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-beta': 'oauth-2025-04-20',
      'User-Agent': options.userAgent ?? 'claude-code/2.1.0',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    ...(options.body !== undefined ? { body: options.body } : {}),
    signal: abortSignalWithTimeout(signal, timeoutMs)
  }
}

export type ClaudeUsageAccount = {
  /** The account's Claude folder, whose settings.json proxy Claude uses over the one Orca launches it with. */
  configDir: string
  networkProxySettings?: NetworkProxySettings
}

const PROXY_ATTEMPT_TIMEOUT_MS = 3_000
const FAILED_PROXY_BACKOFF_MS = 60_000
const MAX_FAILED_PROXY_ENTRIES = 64
const failedAccountProxyBackoff = new Map<string, { until: number; message: string }>()

function recordFailedAccountProxy(proxyUrl: string, error: unknown, now: number): void {
  const message = error instanceof Error ? error.message : String(error)
  if (
    !failedAccountProxyBackoff.has(proxyUrl) &&
    failedAccountProxyBackoff.size >= MAX_FAILED_PROXY_ENTRIES
  ) {
    for (const [key, entry] of failedAccountProxyBackoff) {
      if (entry.until <= now) {
        failedAccountProxyBackoff.delete(key)
      }
    }
    if (failedAccountProxyBackoff.size >= MAX_FAILED_PROXY_ENTRIES) {
      const oldest = failedAccountProxyBackoff.keys().next().value
      if (oldest !== undefined) {
        failedAccountProxyBackoff.delete(oldest)
      }
    }
  }
  failedAccountProxyBackoff.set(proxyUrl, { until: now + FAILED_PROXY_BACKOFF_MS, message })
}

export async function requestClaudeOAuthEndpoint(
  url: string,
  token: string,
  options: ClaudeOAuthRequestOptions,
  signal: AbortSignal | undefined,
  account: ClaudeUsageAccount | undefined
): Promise<Response> {
  const client = getMainHttpClient()
  // Headless client.fetch does not apply app networkProxySettings, so compare only against process.env there.
  const accountProxy = account
    ? await readClaudeSettingsProxy(
        account.configDir,
        client.appliesConfiguredProxy !== false && client.fetchThroughProxy
          ? account.networkProxySettings
          : undefined
      )
    : null
  if (accountProxy?.httpProxyUrl) {
    if (signal?.aborted || options.shouldAbortBeforeSend?.()) {
      throw new DOMException('Request aborted before send', 'AbortError')
    }
    // Fail closed: a resolved settings.json proxy must never leak tokens onto the app-wide route.
    if (!client.fetchThroughProxy) {
      throw new Error(
        'Claude account settings.json configures a proxy that this host cannot enforce for usage checks.'
      )
    }
    const isPost = options.method === 'POST'
    const proxyKey = `${accountProxy.httpProxyUrl}\0${accountProxy.httpProxyBypassRules}`
    const useBackoff = !isPost && !options.skipProxyBackoff
    const failed = useBackoff ? failedAccountProxyBackoff.get(proxyKey) : undefined
    if (failed && failed.until > Date.now()) {
      throw new Error(failed.message)
    }
    const timeoutMs =
      isPost || options.skipProxyBackoff
        ? (options.timeoutMs ?? API_TIMEOUT_MS)
        : PROXY_ATTEMPT_TIMEOUT_MS
    options.onBeforeDispatch?.()
    try {
      const response = await client.fetchThroughProxy(
        accountProxy,
        url,
        oauthRequestInit(token, options, signal, timeoutMs)
      )
      if (!options.skipProxyBackoff) {
        failedAccountProxyBackoff.delete(proxyKey)
      }
      return response
    } catch (error) {
      if (!signal?.aborted && useBackoff && !options.shouldAbortBeforeSend?.()) {
        recordFailedAccountProxy(proxyKey, error, Date.now())
      }
      throw error
    }
  }
  if (options.requireSettledProxy) {
    const session = client.proxySession()
    if (session && !isProxySessionApplicationReady(session)) {
      throw Object.assign(new Error('Proxy policy is not settled'), { name: PROXY_NOT_SETTLED })
    }
  } else {
    await ensureProxyFromEnvironment(url)
  }
  if (signal?.aborted || options.shouldAbortBeforeSend?.()) {
    throw new DOMException('Request aborted before send', 'AbortError')
  }
  options.onBeforeDispatch?.()
  return client.fetch(
    url,
    oauthRequestInit(token, options, signal, options.timeoutMs ?? API_TIMEOUT_MS)
  )
}

export async function fetchClaudeOAuthUsage(
  token: string,
  signal?: AbortSignal,
  account?: ClaudeUsageAccount
): Promise<ProviderRateLimits> {
  if (signal?.aborted) {
    return abortedClaudeRateLimitResult()
  }

  let data: OAuthUsageResponse
  try {
    const response = await requestClaudeOAuthEndpoint(OAUTH_USAGE_URL, token, {}, signal, account)
    if (!response.ok) {
      throw await createOAuthUsageError(response)
    }

    data = await response.json()
  } catch (error) {
    if (signal?.aborted) {
      return abortedClaudeRateLimitResult()
    }
    throw error instanceof OAuthUsageError ? error : new ClaudeUsageRequestError(error)
  }
  if (signal?.aborted) {
    return abortedClaudeRateLimitResult()
  }
  const session = mapClaudeUsageWindow(data.five_hour, 300)
  const weekly = mapClaudeUsageWindow(data.seven_day, 10080)
  return {
    provider: 'claude',
    session,
    weekly,
    fableWeekly: mapFableWeeklyWindow(data),
    // Why only without plan windows: there, spend is overage after a cap, not the account's limit.
    monthly: session || weekly ? null : mapClaudeSpendLimitWindow(data),
    extraUsage: mapClaudeExtraUsage(data),
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }
}
