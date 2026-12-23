import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ensureElectronProxyFromEnvironment } from '../../../network/proxy-settings'
import { getMainHttpClient, type MainHttpFetchInit } from '../../../network/http-client'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import {
  ClaudeUsageRequestError,
  createOAuthUsageError,
  OAuthUsageError
} from './claude-oauth-usage-error'
import { ClaudeAdmissionHeldError, ClaudeDispatchCancelledError } from './claude-usage-holds'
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
  shouldAbortBeforeSend?: () => boolean
  checkBeforeSend?: () => void
  onBeforeDispatch?: () => void
}

function oauthRequestInit(
  token: string,
  options: ClaudeOAuthRequestOptions,
  signal: AbortSignal | undefined,
  beforeSend?: () => void
): MainHttpFetchInit {
  return {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-beta': 'oauth-2025-04-20',
      Accept: 'application/json',
      ...(options.userAgent ? { 'User-Agent': options.userAgent } : {}),
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    ...(options.body !== undefined ? { body: options.body } : {}),
    signal: abortSignalWithTimeout(signal, options.timeoutMs ?? API_TIMEOUT_MS),
    ...(beforeSend ? { beforeSend } : {})
  }
}

export type ClaudeUsageAccount = {
  /** The account's Claude folder, whose settings.json proxy Claude uses over the one Orca launches it with. */
  configDir: string
  networkProxySettings?: NetworkProxySettings
  /** Per-agent env overrides configured for Claude (`agentDefaultEnv.claude`). */
  agentEnv?: Readonly<Record<string, string>>
}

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
          : undefined,
        account.agentEnv,
        { appWideUsesSecureProxyKeysOnly: client.appliesConfiguredProxy === false }
      )
    : null
  const abortIf = (): void => {
    if (signal?.aborted || options.shouldAbortBeforeSend?.()) {
      throw new DOMException('Request aborted before send', 'AbortError')
    }
  }
  const guard = (dispatch?: () => void) =>
    void (abortIf(), options.checkBeforeSend?.(), dispatch?.())
  const beforeSend = (): void => guard(options.onBeforeDispatch)
  if (accountProxy?.httpProxyUrl) {
    abortIf()
    // Fail closed: a resolved Claude proxy must never leak tokens onto the app-wide route.
    if (!client.fetchThroughProxy) {
      throw new Error('Claude configures a proxy that this host cannot enforce for usage checks.')
    }
    const isPost = options.method === 'POST'
    const proxyKey = `${accountProxy.httpProxyUrl}\0${accountProxy.httpProxyBypassRules}`
    const failed = !isPost ? failedAccountProxyBackoff.get(proxyKey) : undefined
    if (failed && failed.until > Date.now()) {
      throw new Error(failed.message)
    }
    guard()
    try {
      const response = await client.fetchThroughProxy(
        accountProxy,
        url,
        oauthRequestInit(token, options, signal, beforeSend),
        { bypassRuleStyle: 'no-proxy' }
      )
      failedAccountProxyBackoff.delete(proxyKey)
      return response
    } catch (error) {
      const skip =
        error instanceof ClaudeAdmissionHeldError || error instanceof ClaudeDispatchCancelledError
      if (!skip && !signal?.aborted && !isPost && !options.shouldAbortBeforeSend?.()) {
        recordFailedAccountProxy(proxyKey, error, Date.now())
      }
      throw error
    }
  }
  if (accountProxy && !accountProxy.httpProxyUrl) {
    abortIf()
    // Fail closed: an explicit direct override must never send tokens onto the active app-wide proxy.
    if (!client.fetchDirect) {
      throw new Error(
        'Claude disables the app-wide proxy, which this host cannot enforce for usage checks.'
      )
    }
    guard()
    return client.fetchDirect(url, oauthRequestInit(token, options, signal, beforeSend))
  }
  await ensureProxyFromEnvironment(url)
  guard()
  return client.fetch(url, oauthRequestInit(token, options, signal, beforeSend))
}

export async function fetchClaudeOAuthUsage(
  token: string,
  signal?: AbortSignal,
  account?: ClaudeUsageAccount,
  hooks?: {
    checkBeforeSend?: () => void
    onBeforeDispatch?: () => void
    onHttpErrorResponse?: (response: Response) => ((error: OAuthUsageError) => void) | void
  },
  planType?: string | null
): Promise<ProviderRateLimits> {
  if (signal?.aborted) {
    return abortedClaudeRateLimitResult()
  }

  let data: OAuthUsageResponse
  try {
    const response = await requestClaudeOAuthEndpoint(
      OAUTH_USAGE_URL,
      token,
      { checkBeforeSend: hooks?.checkBeforeSend, onBeforeDispatch: hooks?.onBeforeDispatch },
      signal,
      account
    )
    if (!response.ok) {
      const onParsedError = hooks?.onHttpErrorResponse?.(response)
      const error = await createOAuthUsageError(response)
      onParsedError?.(error)
      throw error
    }

    data = await response.json()
  } catch (error) {
    if (signal?.aborted) {
      return abortedClaudeRateLimitResult()
    }
    if (error instanceof ClaudeDispatchCancelledError) {
      throw error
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
    extraUsage: mapClaudeExtraUsage(data, session || weekly ? undefined : planType),
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }
}
