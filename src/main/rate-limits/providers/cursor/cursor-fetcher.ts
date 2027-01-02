import { cookieLimitReader } from '../../cookie-limit-reader'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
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
  mapCursorUsageStatus,
  mapCursorUsageSummary,
  parseCursorUsageSummary,
  isCursorTeamLimitedSummary
} from './cursor-usage-mapping'
import { CURSOR_ON_DEMAND_BUCKET_NAME } from '#shared/agent-usage/rate-limits/cursor-usage-buckets'
import {
  CURSOR_DASHBOARD_ORIGIN,
  CURSOR_EXPIRED_MESSAGE,
  CURSOR_SIGNED_OUT_MESSAGE,
  cursorAccountFingerprint,
  cursorTeamProvenance,
  cursorUsageSource,
  fetchCursorDashboardJson,
  makeCursorRateLimitResult,
  type CursorUsageSession,
  type CursorDashboardJsonOutcome
} from './cursor-request-session'

const USAGE_SUMMARY_URL = `${CURSOR_DASHBOARD_ORIGIN}/api/usage-summary`
const USAGE_STATUS_URL = `${CURSOR_DASHBOARD_ORIGIN}/api/dashboard/v2/usage-status?scope=user`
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

/** Desktop cookie readings carry only the team id, not the rest of the auth profile. */
type CursorMeterSession = CursorUsageSession & { teamId?: string | null }

function hasNonZeroUsage(usage: {
  monthly: { usedPercent: number } | null
  buckets: readonly { usedPercent: number }[]
}): boolean {
  return (
    (usage.monthly !== null && usage.monthly.usedPercent > 0) ||
    usage.buckets.some((bucket) => bucket.usedPercent > 0)
  )
}

/** A worker-boundary id must be a positive safe integer; anything else skips v2. */
function meterTeamId(session: CursorMeterSession): string | null {
  const value = session.teamId
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  const numeric = Number(value)
  return Number.isSafeInteger(numeric) && numeric > 0 ? String(numeric) : null
}

const MAX_TEAM_USAGE_COOLDOWNS = 16
const teamUsageRetryAt = new Map<string, number>()

function teamUsageCooldownKey(session: CursorMeterSession): string | null {
  const team = cursorTeamProvenance(meterTeamId(session))
  return team ? `${cursorAccountFingerprint(session)}:${team}` : null
}

function teamUsageCoolingDown(session: CursorMeterSession, now = Date.now()): boolean {
  const key = teamUsageCooldownKey(session)
  if (!key) {
    return false
  }
  const until = teamUsageRetryAt.get(key)
  if (until === undefined) {
    return false
  }
  if (until <= now) {
    teamUsageRetryAt.delete(key)
    return false
  }
  return true
}

function rememberTeamUsageCooldown(session: CursorMeterSession, retryAtMs: number): void {
  const key = teamUsageCooldownKey(session)
  if (!key) {
    return
  }
  if (teamUsageRetryAt.size >= MAX_TEAM_USAGE_COOLDOWNS && !teamUsageRetryAt.has(key)) {
    const oldest = teamUsageRetryAt.keys().next().value
    if (oldest !== undefined) {
      teamUsageRetryAt.delete(oldest)
    }
  }
  teamUsageRetryAt.set(key, retryAtMs)
}

/** Test isolation. A v2 Retry-After must not leak into the next case. */
export function clearCursorTeamUsageCooldowns(): void {
  teamUsageRetryAt.clear()
}

function withAttemptedTeam(
  result: ProviderRateLimits,
  session: CursorMeterSession
): ProviderRateLimits {
  const attemptedTeamProvenance = cursorTeamProvenance(meterTeamId(session))
  if (!attemptedTeamProvenance) {
    return result
  }
  return {
    ...result,
    usageMetadata: { ...result.usageMetadata, attemptedTeamProvenance }
  }
}

/** Legacy usage-summary lags for team accounts; any v2 miss keeps that summary. */
async function fetchTeamLimitedUsage(
  session: CursorMeterSession,
  signal: AbortSignal | undefined,
  networkProxySettings: NetworkProxySettings | undefined,
  summaryMonthly: RateLimitWindow | null
): Promise<RateLimitWindow | null> {
  const teamId = meterTeamId(session)
  if (!teamId || teamUsageCoolingDown(session)) {
    return null
  }
  let outcome: CursorDashboardJsonOutcome
  try {
    outcome = await fetchCursorDashboardJson(
      USAGE_STATUS_URL,
      session,
      signal,
      networkProxySettings,
      'GET',
      {
        'x-cursor-dashboard-surface': 'v2',
        'x-cursor-team-id': teamId
      }
    )
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return null
  }
  if (outcome.kind !== 'data') {
    const retryAtMs = outcome.result.usageMetadata?.retryAtMs
    if (outcome.httpStatus === 429 && typeof retryAtMs === 'number') {
      rememberTeamUsageCooldown(session, retryAtMs)
    }
    return null
  }
  return mapCursorUsageStatus(outcome.data, summaryMonthly, Date.now())
}

/** Unified plans always use current-period usage; other plans use it for sub-monthly cycles or when summary reports 0%. */
async function fetchCurrentPeriodUsage(
  session: CursorUsageSession,
  signal: AbortSignal | undefined,
  networkProxySettings: NetworkProxySettings | undefined,
  unified: boolean
): Promise<CurrentPeriodOutcome> {
  let current: CursorDashboardJsonOutcome
  try {
    current = await fetchCursorDashboardJson(
      CURRENT_PERIOD_USAGE_URL,
      session,
      signal,
      networkProxySettings,
      'POST'
    )
  } catch (error) {
    if (unified) {
      throw error
    }
    return { kind: 'summary' }
  }
  if (current.kind === 'result') {
    // Only retired routes (including HTML app-shell replies) justify fallback; other failures must not publish obsolete zeros.
    const retired =
      [404, 405, 501].includes(current.httpStatus ?? 0) ||
      current.result.usageMetadata?.failureKind === 'parse'
    return unified && !retired ? { kind: 'result', result: current.result } : { kind: 'summary' }
  }
  const usage = mapCursorCurrentPeriodUsage(current.data)
  return usage &&
    (unified || usage.periodMinutes < SUB_MONTHLY_PERIOD_MINUTES || hasNonZeroUsage(usage))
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
    const attemptedTeamProvenance = cursorTeamProvenance(readResult.session.teamId)
    return makeCursorRateLimitResult('error', CURSOR_EXPIRED_MESSAGE, {
      usageMetadata: {
        source: cursorUsageSource(readResult.session),
        credentialSource: readResult.session.source,
        authProvenance: cursorAccountFingerprint(readResult.session),
        failureKind: 'stale-token',
        ...(attemptedTeamProvenance ? { attemptedTeamProvenance } : {})
      }
    })
  }
  return null
}

async function fetchWithAuthFallback(
  sessionRef: { current: CursorAuthSession },
  options: {
    signal?: AbortSignal
    networkProxySettings?: NetworkProxySettings
    asked?: boolean
  }
): Promise<ProviderRateLimits> {
  const initialSession = sessionRef.current
  const triedTokens = new Set<string>()
  let firstRejected: ProviderRateLimits | null = null

  for (let attempt = 0; attempt < MAX_AUTH_FALLBACK_ATTEMPTS; attempt += 1) {
    const session = sessionRef.current
    triedTokens.add(session.token.raw)
    const teamId = meterTeamId(session)
    const { result, summary } = cookieLimitReader
      ? await cookieLimitReader(
          {
            provider: 'cursor',
            source: session.source,
            token: session.token,
            ...(teamId ? { teamId } : {}),
            proxy: options.networkProxySettings
          },
          options.signal
        )
      : await fetchCursorSessionLimits(session, options)
    if (summary !== 'rejected' || options.signal?.aborted) {
      if (summary === 'accepted') {
        forgetRejectedCursorToken(session.token.raw)
      }
      return result
    }
    rememberRejectedCursorToken(session.token.raw)
    firstRejected ??= result
    if (attempt + 1 >= MAX_AUTH_FALLBACK_ATTEMPTS) {
      sessionRef.current = initialSession
      return firstRejected
    }
    // Fallback reads never re-prompt keyring/Keychain: the initial read already retried on force.
    const fallback = await readCursorAuthSession({
      retryLinuxKeyringError: false,
      asked: options.asked,
      excludeTokens: triedTokens
    })
    // The IDE login may still work, so ask for a click instead of a new CLI sign-in.
    if (fallback.status === 'error' && fallback.failureKind === 'keychain-permission-needed') {
      sessionRef.current = initialSession
      return credentialFailure(fallback) ?? firstRejected
    }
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
  return firstRejected ?? makeCursorRateLimitResult('error', CURSOR_EXPIRED_MESSAGE)
}

/** Read Cursor allowance without running login or writing credentials. */
export async function fetchCursorRateLimits(
  options: {
    signal?: AbortSignal
    authReadResult?: CursorAuthReadResult
    onSessionFallback?: (session: CursorAuthSession) => void
    networkProxySettings?: NetworkProxySettings
    retryLinuxKeyringError?: boolean
    /** A person asked, so a fallback to the IDE login may ask for its Keychain entry. */
    asked?: boolean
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
    return await fetchWithAuthFallback(sessionRef, options)
  } catch {
    const activeSession = sessionRef.current
    return withAttemptedTeam(
      makeCursorRateLimitResult('error', 'Cursor usage request failed', {
        usageMetadata: {
          source: cursorUsageSource(activeSession),
          credentialSource: activeSession.source,
          authProvenance: cursorAccountFingerprint(activeSession),
          failureKind: 'network'
        }
      }),
      activeSession
    )
  } finally {
    if (sessionRef.current !== readResult.session) {
      options.onSessionFallback?.(sessionRef.current)
    }
  }
}

export async function fetchCursorSessionLimits(
  activeSession: CursorMeterSession,
  options: { signal?: AbortSignal; networkProxySettings?: NetworkProxySettings }
): Promise<{ result: ProviderRateLimits; summary: 'accepted' | 'rejected' | 'failed' }> {
  const outcome = await fetchCursorDashboardJson(
    USAGE_SUMMARY_URL,
    activeSession,
    options.signal,
    options.networkProxySettings
  )
  if (outcome.kind === 'result') {
    return {
      result: withAttemptedTeam(outcome.result, activeSession),
      summary: outcome.httpStatus === 401 ? 'rejected' : 'failed'
    }
  }
  return { result: await mapSummary(outcome.data), summary: 'accepted' }

  async function mapSummary(data: unknown): Promise<ProviderRateLimits> {
    const source = cursorUsageSource(activeSession)
    const metadata = {
      source,
      credentialSource: activeSession.source,
      authProvenance: cursorAccountFingerprint(activeSession)
    }
    const summary = parseCursorUsageSummary(data)
    const mapped = mapCursorUsageSummary(summary)

    if (!mapped.isUnlimited && isCursorTeamLimitedSummary(summary)) {
      const teamWindow = await fetchTeamLimitedUsage(
        activeSession,
        options.signal,
        options.networkProxySettings,
        mapped.monthly
      )
      if (teamWindow) {
        // Model pools from the stale summary hide this monthly row (#49904).
        const onDemand = mapped.buckets.filter(
          (bucket) => bucket.name === CURSOR_ON_DEMAND_BUCKET_NAME
        )
        const teamProvenance = cursorTeamProvenance(meterTeamId(activeSession))
        return makeCursorRateLimitResult('ok', null, {
          monthly: teamWindow,
          ...(onDemand.length > 0 ? { buckets: onDemand } : {}),
          planType: mapped.planType,
          usageMetadata: {
            ...metadata,
            ...(teamProvenance ? { teamProvenance } : {})
          }
        })
      }
    }

    const unified = mapped.planType?.startsWith('unified_') === true
    const planPools = mapped.buckets.filter(
      (bucket) => bucket.name !== CURSOR_ON_DEMAND_BUCKET_NAME
    )
    // Weekly/new plans can leave obsolete monthly zeros in usage-summary; probe current-period usage when all plan usage is 0%.
    const summaryIdle =
      !mapped.isUnlimited &&
      (mapped.monthly !== null || planPools.length > 0) &&
      !hasNonZeroUsage({ monthly: mapped.monthly, buckets: planPools })
    if (unified || summaryIdle) {
      const current = await fetchCurrentPeriodUsage(
        activeSession,
        options.signal,
        options.networkProxySettings,
        unified
      )
      if (current.kind === 'result') {
        return withAttemptedTeam(current.result, activeSession)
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
      return withAttemptedTeam(legacy.result, activeSession)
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
  }
}
