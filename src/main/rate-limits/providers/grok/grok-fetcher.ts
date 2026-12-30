import { getMainHttpClient } from '../../../network/http-client'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'
import {
  isGrokAccessTokenFresh,
  readGrokAuthSessionAsync,
  type GrokAuthReadResult,
  type GrokAuthSession
} from './grok-auth'
import {
  billingUsageResult,
  grokCliUnsupportedResult,
  grokLoginIdentity,
  grokSessionAttemptedAccount,
  grokUsageResult as result,
  resolveGrokBillingConfig as resolveBillingConfig,
  type GrokBillingConfig,
  type GrokBillingResponse
} from './grok-usage-result'
import {
  defaultUsedPredatesWeek,
  mapMonthlyUsage,
  mapWeeklyCredits,
  reportsAnyUsageScalar,
  reportsPositiveSpend
} from './grok-billing-config'
import {
  fetchGrokCliUsage,
  refreshGrokCliSession,
  type GrokCliCommandOptions
} from './grok-cli-usage'

// xAI requires the billing endpoint/headers used by Grok CLI.
const GROK_CLI_PROXY_BASE =
  process.env.GROK_CLI_CHAT_PROXY_BASE_URL?.trim().replace(/\/$/, '') ||
  'https://cli-chat-proxy.grok.com/v1'
const BILLING_CREDITS_URL = `${GROK_CLI_PROXY_BASE}/billing?format=credits`
// Some unified accounts expose monthly budget only in the default billing view.
const BILLING_DEFAULT_URL = `${GROK_CLI_PROXY_BASE}/billing`
const API_TIMEOUT_MS = 10_000

const GROK_CLI_AUTH_HEADER = 'xai-grok-cli'

function grokRequestHeaders(session: GrokAuthSession): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${session.accessToken}`,
    'X-XAI-Token-Auth': GROK_CLI_AUTH_HEADER,
    Accept: 'application/json'
  }
  if (session.userId) {
    headers['x-userid'] = session.userId
  }
  return headers
}

type GrokBillingFetchOutcome =
  | { kind: 'data'; data: GrokBillingResponse }
  | { kind: 'result'; result: ProviderRateLimits }

async function fetchBillingData(
  url: string,
  session: GrokAuthSession,
  signal?: AbortSignal
): Promise<GrokBillingFetchOutcome> {
  const res = await getMainHttpClient().fetch(url, {
    headers: grokRequestHeaders(session),
    signal: abortSignalWithTimeout(signal, API_TIMEOUT_MS)
  })
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel().catch(() => undefined)
    return {
      kind: 'result',
      result: result('error', `Grok usage request unauthorized (HTTP ${res.status})`)
    }
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    return {
      kind: 'result',
      result: result('error', `Grok usage request failed (HTTP ${res.status})`)
    }
  }
  const data: unknown = await res.json()
  return {
    kind: 'data',
    data: typeof data === 'object' && data !== null ? (data as GrokBillingResponse) : {}
  }
}

type GrokMonthlyFallbackOutcome =
  | { kind: 'window'; window: RateLimitWindow | null; config: GrokBillingConfig }
  | { kind: 'result'; result: ProviderRateLimits }

// Propagate request errors so stale monthly quota survives; only successful allowance-free responses mean unavailable.
async function fetchMonthlyUsageFallback(
  session: GrokAuthSession,
  signal?: AbortSignal
): Promise<GrokMonthlyFallbackOutcome> {
  const outcome = await fetchBillingData(BILLING_DEFAULT_URL, session, signal)
  if (outcome.kind === 'result') {
    return outcome
  }
  const config = outcome.data.config ?? outcome.data
  return { kind: 'window', window: mapMonthlyUsage(config), config }
}

// Grok CLI owns login/refresh; Orca only reads its session file.
export async function fetchGrokRateLimits(
  options: GrokCliCommandOptions & {
    authReadResult?: GrokAuthReadResult
    onBeforeAuthReread?: () => Promise<void>
  } = {}
): Promise<ProviderRateLimits> {
  const readResult = options.authReadResult ?? (await readGrokAuthSessionAsync())
  if (readResult.status === 'missing') {
    return result('unavailable', 'Not signed in to Grok — run grok login')
  }
  if (readResult.status === 'error') {
    return result('error', readResult.error)
  }
  let session = readResult.session
  let cliFallbackResult: ProviderRateLimits | null = null
  let loginSession = session
  const cursorSession = readResult.cursorIssued ? readResult.session : readResult.freshCursorSession
  if (cursorSession) {
    const cliUsage = await fetchGrokCliUsage(cursorSession, options)
    if (cliUsage.kind === 'ok') {
      return cliUsage.limits
    }
    if (cliUsage.kind === 'error') {
      cliFallbackResult = result('error', cliUsage.message, { source: 'cli' })
      if (readResult.cursorIssued || options.signal?.aborted) {
        return cliFallbackResult
      }
    } else if (readResult.cursorIssued || cliUsage.reason === 'plan') {
      // Mixed-session rejections omit attemptedAccount because `grok usage --json` takes no session selector.
      const attemptedAccount =
        readResult.cursorIssued && cliUsage.reason === 'plan'
          ? grokSessionAttemptedAccount(cursorSession)
          : undefined
      cliFallbackResult = grokCliUnsupportedResult(cliUsage.reason, attemptedAccount)
      if (readResult.cursorIssued) {
        return cliFallbackResult
      }
    }
  }
  if (!isGrokAccessTokenFresh(session)) {
    // Ask Grok CLI to silently refresh its expired xAI token once before surfacing delegated-refresh guidance (#36679).
    const refreshedCli = await refreshGrokCliSession(session, options)
    if (options.signal?.aborted) {
      return result('error', 'Grok usage refresh was cancelled.', { source: 'cli' })
    }
    if (refreshedCli) {
      await options.onBeforeAuthReread?.()
      if (options.signal?.aborted) {
        return result('error', 'Grok usage refresh was cancelled.', { source: 'cli' })
      }
      const refreshed = await readGrokAuthSessionAsync()
      if (refreshed.status === 'missing') {
        return result('unavailable', 'Not signed in to Grok — run grok login')
      }
      if (refreshed.status === 'ok') {
        loginSession = refreshed.session
        if (!refreshed.cursorIssued) {
          session = refreshed.session
        }
      }
    }
  }
  if (!isGrokAccessTokenFresh(session)) {
    if (cliFallbackResult !== null) {
      return cliFallbackResult
    }
    // Missing auth returned earlier; this stored session refreshes on next Grok use, so do not request login (#8497).
    return result(
      'error',
      'Grok sign-in expired — run grok on the computer running Orca; sign in if prompted. No chat message is needed.',
      {
        failureKind: 'delegated-refresh-required',
        source: 'oauth',
        loginIdentity: grokLoginIdentity(loginSession)
      }
    )
  }

  try {
    const outcome = await fetchBillingData(BILLING_CREDITS_URL, session, options.signal)
    if (outcome.kind === 'result') {
      return outcome.result
    }
    const config = resolveBillingConfig(outcome.data)
    // Successful allowance-free plans hide the bar instead of showing a permanent error.
    if (!config) {
      return result('unavailable', 'Grok billing response did not include config')
    }
    const hasExplicitPercent =
      typeof config.creditUsagePercent === 'number' && Number.isFinite(config.creditUsagePercent)
    const creditsTier = config.subscriptionTier?.trim() || undefined
    // Do not synthesize 0% from the credits view before checking the default view when tier is omitted (#42145).
    const weekly = hasExplicitPercent || creditsTier !== undefined ? mapWeeklyCredits(config) : null
    if (weekly) {
      return billingUsageResult({ weekly }, creditsTier, session)
    }
    // Credits responses may already carry monthly budgets; preserve their window and avoid a redundant request.
    const creditsMonthly = mapMonthlyUsage(config)
    if (creditsMonthly) {
      return billingUsageResult({ monthly: creditsMonthly }, creditsTier, session)
    }
    // A percent-free credits view may still have monthly quota in the default view.
    const fallback = await fetchMonthlyUsageFallback(session, options.signal)
    if (fallback.kind === 'result') {
      return fallback.result
    }
    // Weekly 0% from an omitted credits cap (#44412) needs the default view's zero cap and no spend this week,
    // so #15740 usage hidden in one view stays unknown.
    const { onDemandCap, used } = fallback.config
    const effectiveTier = creditsTier ?? (fallback.config.subscriptionTier?.trim() || undefined)
    const weeklyConfig = { onDemandCap, ...config, subscriptionTier: effectiveTier }
    const weekUsed = defaultUsedPredatesWeek(weeklyConfig, fallback.config) ? undefined : used
    const skipZeroWeekly =
      fallback.window !== null || reportsPositiveSpend({ ...fallback.config, used: weekUsed })
    const zeroWeekly = skipZeroWeekly ? null : mapWeeklyCredits({ used: weekUsed, ...weeklyConfig })
    if (fallback.window || zeroWeekly) {
      return billingUsageResult(
        { monthly: fallback.window, weekly: zeroWeekly },
        effectiveTier,
        session
      )
    }
    // Reported spend without a computable percent is unknown usage, not zero or quota-less.
    return reportsAnyUsageScalar(config) || reportsAnyUsageScalar(fallback.config)
      ? result('unavailable', 'Grok did not report a usage percentage for this account')
      : result('unavailable', 'Grok billing response did not include credit usage')
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Grok usage request failed'
    return result('error', message, { failureKind: classifyThrownUsageRequestError(err) })
  }
}
