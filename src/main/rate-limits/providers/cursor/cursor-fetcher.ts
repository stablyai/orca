import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import {
  readCursorAuthSession,
  type CursorAuthReadResult,
  type CursorAuthSession
} from './cursor-auth'
import {
  clearRejectedCursorTokens,
  forgetRejectedCursorToken,
  isCursorSessionTokenExpired,
  isCursorTokenRejected,
  rememberRejectedCursorToken
} from './cursor-session-token'
import {
  mapCursorCurrentPeriodUsage,
  type CursorCurrentPeriodUsage,
  mapCursorLegacyRequestQuota,
  mapCursorUsageSummary,
  parseCursorUsageSummary
} from './cursor-usage-mapping'
import { CURSOR_ON_DEMAND_BUCKET_NAME } from '../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import {
  CURSOR_DASHBOARD_ORIGIN,
  CURSOR_EXPIRED_MESSAGE,
  CURSOR_SIGNED_OUT_MESSAGE,
  cursorAccountFingerprint,
  cursorUsageSource,
  fetchCursorDashboardJson,
  fetchCursorPeriodRpc,
  makeCursorRateLimitResult,
  type CursorDashboardJsonOutcome
} from './cursor-request-session'

const USAGE_SUMMARY_URL = `${CURSOR_DASHBOARD_ORIGIN}/api/usage-summary`
const CURRENT_PERIOD_USAGE_URL = `${CURSOR_DASHBOARD_ORIGIN}/api/dashboard/get-current-period-usage`
const LEGACY_USAGE_URL = `${CURSOR_DASHBOARD_ORIGIN}/api/usage`
// Shorter than any monthly billing cycle (28-31 days), e.g. a weekly Premium seat.
const SUB_MONTHLY_PERIOD_MINUTES = 27 * 24 * 60
// Bounded across the 3 credential sources (keychain, CLI auth file, IDE desktop DB).
const MAX_AUTH_FALLBACK_ATTEMPTS = 3

type CurrentPeriodOutcome =
  | { kind: 'usage'; usage: CursorCurrentPeriodUsage }
  | { kind: 'result'; result: ProviderRateLimits }
  | { kind: 'summary' }

type RequestOptions = { signal?: AbortSignal; networkProxySettings?: NetworkProxySettings }

async function resolveWebChallenge(
  challenge: ProviderRateLimits | null,
  session: CursorAuthSession,
  options: RequestOptions
): Promise<CurrentPeriodOutcome> {
  const rpc = await fetchCursorPeriodRpc(session, options.signal, options.networkProxySettings)
  if (rpc?.kind === 'result' && rpc.httpStatus === 429) {
    return { kind: 'result', result: rpc.result }
  }
  const usage = rpc?.kind === 'data' ? mapCursorCurrentPeriodUsage(rpc.data, 'rpc') : null
  if (!usage && challenge) {
    return { kind: 'result', result: challenge }
  }
  return selectPeriodUsage(usage, challenge !== null)
}

function hasNonZeroUsage({
  monthly,
  buckets
}: Pick<CursorCurrentPeriodUsage, 'monthly' | 'buckets'>): boolean {
  return (monthly?.usedPercent ?? 0) > 0 || buckets.some((bucket) => bucket.usedPercent > 0)
}

/** Unified plans always use current-period usage; other plans use it for sub-monthly cycles or when summary reports 0%. */
async function fetchCurrentPeriodUsage(
  session: CursorAuthSession,
  options: RequestOptions,
  unified: boolean
): Promise<CurrentPeriodOutcome> {
  let current: CursorDashboardJsonOutcome
  try {
    current = await fetchCursorDashboardJson(
      CURRENT_PERIOD_USAGE_URL,
      session,
      options.signal,
      options.networkProxySettings,
      'POST'
    )
  } catch (error) {
    if (unified) {
      throw error
    }
    return { kind: 'summary' }
  }
  if (current.kind === 'result') {
    if (current.webChallenge) {
      return resolveWebChallenge(unified ? current.result : null, session, options)
    }
    // Only retired routes (including HTML app-shell replies) justify fallback; other failures must not publish obsolete zeros.
    const retired =
      [404, 405, 501].includes(current.httpStatus ?? 0) ||
      current.result.usageMetadata?.failureKind === 'parse'
    return unified && !retired ? { kind: 'result', result: current.result } : { kind: 'summary' }
  }
  return selectPeriodUsage(mapCursorCurrentPeriodUsage(current.data), unified)
}

function selectPeriodUsage(
  usage: CursorCurrentPeriodUsage | null,
  required: boolean
): CurrentPeriodOutcome {
  return usage &&
    (required || usage.periodMinutes < SUB_MONTHLY_PERIOD_MINUTES || hasNonZeroUsage(usage))
    ? { kind: 'usage', usage }
    : { kind: 'summary' }
}

function credentialFailure(readResult: CursorAuthReadResult): ProviderRateLimits | null {
  if (readResult.status === 'missing') {
    return makeCursorRateLimitResult('unavailable', CURSOR_SIGNED_OUT_MESSAGE, {
      usageMetadata: { failureKind: 'missing-credentials' }
    })
  }
  if (readResult.status === 'error') {
    return makeCursorRateLimitResult('error', readResult.error, {
      usageMetadata: { failureKind: readResult.failureKind ?? 'missing-credentials' }
    })
  }
  // Orca reads tokens only; report expiry (or cached 401 rejection) and let cursor-agent or Cursor IDE refresh.
  if (
    isCursorSessionTokenExpired(readResult.session.token) ||
    isCursorTokenRejected(readResult.session.token.raw)
  ) {
    return makeCursorRateLimitResult('error', CURSOR_EXPIRED_MESSAGE, {
      usageMetadata: {
        source: cursorUsageSource(readResult.session),
        credentialSource: readResult.session.source,
        authProvenance: cursorAccountFingerprint(readResult.session),
        failureKind: 'stale-token'
      }
    })
  }
  return null
}

async function fetchSummaryWithAuthFallback(
  sessionRef: { current: CursorAuthSession },
  options: RequestOptions
): Promise<CursorDashboardJsonOutcome> {
  const initialSession = sessionRef.current
  const triedTokens = new Set<string>()
  let firstRejected: CursorDashboardJsonOutcome | null = null

  for (let attempt = 0; attempt < MAX_AUTH_FALLBACK_ATTEMPTS; attempt += 1) {
    const session = sessionRef.current
    triedTokens.add(session.token.raw)
    const outcome = await fetchCursorDashboardJson(
      USAGE_SUMMARY_URL,
      session,
      options.signal,
      options.networkProxySettings
    )
    if (outcome.kind === 'data' || outcome.httpStatus !== 401 || options.signal?.aborted) {
      if (outcome.kind === 'data') {
        forgetRejectedCursorToken(session.token.raw)
      }
      return outcome
    }
    rememberRejectedCursorToken(session.token.raw)
    firstRejected ??= outcome
    if (attempt + 1 >= MAX_AUTH_FALLBACK_ATTEMPTS) {
      sessionRef.current = initialSession
      return firstRejected
    }
    // Fallback reads never re-prompt keyring/Keychain: the initial read already retried on force.
    const fallback = await readCursorAuthSession({
      retryLinuxKeyringError: false,
      excludeTokens: triedTokens
    })
    if (
      fallback.status !== 'ok' ||
      isCursorSessionTokenExpired(fallback.session.token) ||
      isCursorTokenRejected(fallback.session.token.raw) ||
      triedTokens.has(fallback.session.token.raw)
    ) {
      sessionRef.current = initialSession
      return firstRejected
    }
    sessionRef.current = fallback.session
  }
  sessionRef.current = initialSession
  return (
    firstRejected ?? {
      kind: 'result',
      httpStatus: 401,
      result: makeCursorRateLimitResult('error', CURSOR_EXPIRED_MESSAGE, {
        usageMetadata: {
          source: cursorUsageSource(initialSession),
          credentialSource: initialSession.source,
          authProvenance: cursorAccountFingerprint(initialSession),
          failureKind: 'stale-token'
        }
      })
    }
  )
}

/** Read Cursor allowance without running login or writing credentials. */
export async function fetchCursorRateLimits(
  options: RequestOptions & {
    authReadResult?: CursorAuthReadResult
    retryLinuxKeyringError?: boolean
  } = {}
): Promise<ProviderRateLimits> {
  if (options.retryLinuxKeyringError) {
    clearRejectedCursorTokens()
  }
  const readResult =
    options.authReadResult ??
    (await readCursorAuthSession({ retryLinuxKeyringError: options.retryLinuxKeyringError }))
  const failure = credentialFailure(readResult)
  if (failure || readResult.status !== 'ok') {
    return failure ?? makeCursorRateLimitResult('unavailable', CURSOR_SIGNED_OUT_MESSAGE)
  }

  const sessionRef = { current: readResult.session }
  try {
    const outcome = await fetchSummaryWithAuthFallback(sessionRef, options)
    const activeSession = sessionRef.current
    const metadata = {
      source: cursorUsageSource(activeSession),
      credentialSource: activeSession.source,
      authProvenance: cursorAccountFingerprint(activeSession)
    }
    if (outcome.kind === 'result' && !outcome.webChallenge) {
      return outcome.result
    }
    const mapped = mapCursorUsageSummary(
      outcome.kind === 'data' ? parseCursorUsageSummary(outcome.data) : {}
    )

    const unified = mapped.planType?.startsWith('unified_') === true
    const planPools = mapped.buckets.filter(
      (bucket) => bucket.name !== CURSOR_ON_DEMAND_BUCKET_NAME
    )
    // Weekly/new plans can leave obsolete monthly zeros in usage-summary; probe current-period usage when all plan usage is 0%.
    const summaryIdle =
      !mapped.isUnlimited &&
      (mapped.monthly !== null || planPools.length > 0) &&
      !hasNonZeroUsage({ monthly: mapped.monthly, buckets: planPools })
    if (outcome.kind === 'result' || unified || summaryIdle) {
      const current =
        outcome.kind === 'result'
          ? await resolveWebChallenge(outcome.result, activeSession, options)
          : await fetchCurrentPeriodUsage(activeSession, options, unified)
      if (current.kind === 'result') {
        return current.result
      }
      if (current.kind === 'usage') {
        const period = current.usage
        return makeCursorRateLimitResult('ok', null, {
          ...(period.monthly ? { monthly: period.monthly } : {}),
          buckets: [
            ...period.buckets,
            ...mapped.buckets.filter((bucket) => bucket.name === CURSOR_ON_DEMAND_BUCKET_NAME)
          ],
          planType: mapped.planType,
          usageMetadata: metadata
        })
      }
    }

    // Unlimited plans retain account/plan identity without a misleading quota bar.
    if (mapped.isUnlimited) {
      return makeCursorRateLimitResult('ok', null, {
        planType: mapped.planType,
        usageMetadata: metadata
      })
    }
    if (mapped.monthly || mapped.buckets.length > 0) {
      return makeCursorRateLimitResult('ok', null, {
        ...(mapped.monthly ? { monthly: mapped.monthly } : {}),
        ...(mapped.buckets.length > 0 ? { buckets: mapped.buckets } : {}),
        planType: mapped.planType,
        usageMetadata: metadata
      })
    }

    // Older request-quota plans lack individualUsage; try per-model quotas before declaring no allowance.
    const legacy = await fetchCursorDashboardJson(
      `${LEGACY_USAGE_URL}?user=${encodeURIComponent(activeSession.token.subject)}`,
      activeSession,
      options.signal,
      options.networkProxySettings
    )
    if (legacy.kind === 'result') {
      return legacy.result
    }
    const legacyWindow = mapCursorLegacyRequestQuota(legacy.data)
    if (legacyWindow) {
      return makeCursorRateLimitResult('ok', null, {
        monthly: legacyWindow,
        planType: mapped.planType,
        usageMetadata: metadata
      })
    }

    // Successful allowance-free plans are unavailable, not permanently failing; hide their bar.
    return makeCursorRateLimitResult(
      'unavailable',
      'Cursor reported no usage allowance for this account',
      {
        planType: mapped.planType,
        usageMetadata: { ...metadata, failureKind: 'usage-unavailable' }
      }
    )
  } catch {
    const activeSession = sessionRef.current
    return makeCursorRateLimitResult('error', 'Cursor usage request failed', {
      usageMetadata: {
        source: cursorUsageSource(activeSession),
        credentialSource: activeSession.source,
        authProvenance: cursorAccountFingerprint(activeSession),
        failureKind: 'network'
      }
    })
  }
}
