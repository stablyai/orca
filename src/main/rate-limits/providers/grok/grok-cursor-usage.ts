import { z } from 'zod'
import { getMainHttpClient } from '../../../network/http-client'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import {
  finiteNumber,
  parseCursorTimestampMs,
  SUB_MONTHLY_PERIOD_MINUTES
} from '../cursor/cursor-usage-mapping'
import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'
import type { GrokAuthSession } from './grok-auth'
import {
  billingUsageResult,
  grokRateLimitResult,
  MONTHLY_WINDOW_MINUTES,
  parseResetDescription,
  WEEKLY_WINDOW_MINUTES
} from './grok-usage-result'

// Grok Build 2.0's agent-host answers `grok usage` from these Cursor RPCs with the cursor::session token (#54210).
const DASHBOARD_RPC_BASE = 'https://api2.cursor.sh/aiserver.v1.DashboardService'
const API_TIMEOUT_MS = 10_000

const currentPeriodSchema = lazyZodSchema(() =>
  z
    .object({
      billingCycleStart: z.unknown(),
      billingCycleEnd: z.unknown(),
      planUsage: z
        .object({ totalPercentUsed: z.unknown(), includedSpend: z.unknown(), limit: z.unknown() })
        .partial()
        .nullish()
    })
    .partial()
)

const planInfoSchema = lazyZodSchema(() =>
  z
    .object({
      planInfo: z
        .object({
          planName: z.unknown(),
          includedUsagePeriod: z.unknown(),
          includedUsageResetsAt: z.unknown(),
          billingCycleEnd: z.unknown()
        })
        .partial()
        .nullish()
    })
    .partial()
)

type IncludedPeriod = 'weekly' | 'monthly'

function positiveMs(value: unknown): number | null {
  const ms = parseCursorTimestampMs(value)
  return ms !== null && ms > 0 ? ms : null
}

// Connect JSON spells enums by name; numeric values come from binary-to-JSON proxies.
function includedPeriod(value: unknown): IncludedPeriod | null {
  if (value === 2 || (typeof value === 'string' && value.endsWith('WEEKLY'))) {
    return 'weekly'
  }
  if (value === 1 || (typeof value === 'string' && value.endsWith('MONTHLY'))) {
    return 'monthly'
  }
  return null
}

type FailedRpc = Exclude<RpcOutcome, { kind: 'data' }>

type RpcOutcome =
  | { kind: 'data'; data: unknown }
  | { kind: 'status'; status: number }
  | { kind: 'thrown'; error: unknown }
  | { kind: 'invalid' }

type GrokCursorUsage = { period: IncludedPeriod; window: RateLimitWindow; planName?: string }

/** Mirrors Grok's agent-host account usage summary: plan percent, plan period and its reset. */
function mapGrokCursorUsage(
  currentPeriod: unknown,
  planInfo: RpcOutcome
): GrokCursorUsage | { failure: FailedRpc } | null {
  const usage = currentPeriodSchema.safeParse(currentPeriod)
  if (!usage.success) {
    return { failure: { kind: 'invalid' } }
  }
  const pool = usage.data.planUsage
  if (!pool) {
    return null
  }
  const limit = finiteNumber(pool.limit)
  // proto3 JSON omits zero spend.
  const percent =
    finiteNumber(pool.totalPercentUsed) ??
    (limit !== null && limit > 0 ? ((finiteNumber(pool.includedSpend) ?? 0) / limit) * 100 : null)
  if (percent === null) {
    return null
  }
  const parsedPlan = planInfo.kind === 'data' ? planInfoSchema.safeParse(planInfo.data) : null
  const plan = parsedPlan?.success ? parsedPlan.data.planInfo : null
  const startMs = positiveMs(usage.data.billingCycleStart)
  const endMs = positiveMs(usage.data.billingCycleEnd)
  const cycleMinutes =
    startMs !== null && endMs !== null && endMs > startMs ? (endMs - startMs) / 60_000 : null
  let period = includedPeriod(plan?.includedUsagePeriod)
  // Orca's guess when Grok's plan period is unspecified.
  if (period === null) {
    if (cycleMinutes !== null && cycleMinutes < SUB_MONTHLY_PERIOD_MINUTES) {
      period = 'weekly'
    } else if (!parsedPlan?.success) {
      // Keeps the last good window through the stale policy instead of relabelling a weekly plan as monthly.
      return { failure: planInfo.kind === 'data' ? { kind: 'invalid' } : planInfo }
    } else {
      period = 'monthly'
    }
  }
  const resetsAt =
    period === 'weekly'
      ? (positiveMs(plan?.includedUsageResetsAt) ?? endMs)
      : (endMs ?? positiveMs(plan?.billingCycleEnd))
  const planName = typeof plan?.planName === 'string' ? plan.planName.trim() : ''
  return {
    period,
    window: {
      usedPercent: Math.min(100, Math.max(0, percent)),
      windowMinutes: period === 'weekly' ? WEEKLY_WINDOW_MINUTES : MONTHLY_WINDOW_MINUTES,
      resetsAt,
      resetDescription: parseResetDescription(resetsAt ?? undefined)
    },
    ...(planName ? { planName } : {})
  }
}

async function postDashboardRpc(
  method: string,
  session: GrokAuthSession,
  signal?: AbortSignal
): Promise<RpcOutcome> {
  const res = await getMainHttpClient().fetch(`${DASHBOARD_RPC_BASE}/${method}`, {
    method: 'POST',
    // Keep redirects visible without forwarding the token, and keep Electron's cookie jar out.
    redirect: 'manual',
    credentials: 'omit',
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Connect-Protocol-Version': '1',
      // Grok's agent-host sends these routing headers on the same calls.
      'x-cursor-client-type': 'cli',
      'x-cursor-client-app': 'cli',
      'x-cursor-app-domain': 'agent',
      ...(session.cursorTeamId === null ? {} : { 'x-cursor-team-id': String(session.cursorTeamId) })
    },
    body: '{}',
    signal: abortSignalWithTimeout(signal, API_TIMEOUT_MS)
  })
  if (!res.ok) {
    // The main HTTP client requires unread bodies to be cancelled.
    await res.body?.cancel().catch(() => undefined)
    return { kind: 'status', status: res.status }
  }
  return { kind: 'data', data: await res.json() }
}

function failedRpcResult(outcome: FailedRpc): ProviderRateLimits {
  if (outcome.kind === 'thrown') {
    return grokRateLimitResult('error', 'Grok usage request failed', {
      failureKind: classifyThrownUsageRequestError(outcome.error)
    })
  }
  if (outcome.kind === 'invalid') {
    return grokRateLimitResult('error', 'Grok usage request failed', { failureKind: 'parse' })
  }
  return grokRateLimitResult(
    'error',
    outcome.status === 401 || outcome.status === 403
      ? `Grok usage request unauthorized (HTTP ${outcome.status})`
      : `Grok usage request failed (HTTP ${outcome.status})`,
    outcome.status === 429 ? { failureKind: 'rate-limited' } : undefined
  )
}

export async function fetchGrokCursorUsage(
  session: GrokAuthSession,
  signal?: AbortSignal
): Promise<ProviderRateLimits> {
  const [current, planInfo] = await Promise.all([
    postDashboardRpc('GetCurrentPeriodUsage', session, signal),
    // A failed plan read only matters when the billing cycle cannot tell the period.
    postDashboardRpc('GetPlanInfo', session, signal).catch((error: unknown): RpcOutcome => ({
      kind: 'thrown',
      error
    }))
  ])
  if (current.kind !== 'data') {
    return failedRpcResult(current)
  }
  const mapped = mapGrokCursorUsage(current.data, planInfo)
  if (mapped && 'failure' in mapped) {
    return failedRpcResult(mapped.failure)
  }
  if (!mapped) {
    return grokRateLimitResult('unavailable', 'Grok billing response did not include credit usage')
  }
  const windows =
    mapped.period === 'weekly' ? { weekly: mapped.window } : { monthly: mapped.window }
  return billingUsageResult(windows, mapped.planName, session)
}
