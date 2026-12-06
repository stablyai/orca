import type { RateLimitWindow } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

const MONTH_MINUTES = 30 * 24 * 60

export type QwenTokenPlanGatewayResult =
  | { kind: 'ok'; data: Record<string, unknown> }
  | { kind: 'signed-out' }
  | { kind: 'shape' }

export type QwenTokenPlanReading = {
  monthly: RateLimitWindow
  creditUsage: { used: number; total: number } | null
  planType: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function readQwenTokenPlanSecToken(body: string): string | null {
  const match = /"(?:secToken|sec_token)"\s*:\s*"([^"]+)"/.exec(body)
  return match?.[1] ?? null
}

/** Unwrap the gateway envelope; a login/session/token complaint means the Cookie is stale. */
export function readQwenTokenPlanGatewayData(payload: unknown): QwenTokenPlanGatewayResult {
  const outer = isRecord(payload) ? payload : null
  const dataV2 = isRecord(outer?.data) ? outer.data.DataV2 : null
  const inner = isRecord(dataV2) && isRecord(dataV2.data) ? dataV2.data : null
  if (inner?.code === 'SUCCESS' && isRecord(inner.data)) {
    return { kind: 'ok', data: inner.data }
  }
  const reasons = [inner?.msg, outer?.message, outer?.code].filter(
    (value): value is string => typeof value === 'string'
  )
  return reasons.some((reason) => /login|session|token/i.test(reason))
    ? { kind: 'signed-out' }
    : { kind: 'shape' }
}

export function mapQwenTokenPlanUsage(
  usage: Record<string, unknown>,
  subscription: Record<string, unknown> | null
): QwenTokenPlanReading | null {
  const total = finiteNumber(usage.per1MonthTotalCredits)
  const used = finiteNumber(usage.per1MonthUsedCredits)
  const reported = finiteNumber(usage.per1MonthPercentage)
  const ratio = reported ?? (used !== null && total !== null && total > 0 ? used / total : null)
  if (ratio === null) {
    return null
  }
  const resetsAt = finiteNumber(usage.per1MonthResetTime)
  return {
    monthly: {
      usedPercent: Math.min(100, Math.max(0, ratio * 100)),
      windowMinutes: MONTH_MINUTES,
      resetsAt: resetsAt !== null && resetsAt > 0 ? resetsAt : null,
      resetDescription: null
    },
    creditUsage: used !== null && total !== null && total > 0 && used >= 0 ? { used, total } : null,
    planType: typeof subscription?.specCode === 'string' ? subscription.specCode : null
  }
}
