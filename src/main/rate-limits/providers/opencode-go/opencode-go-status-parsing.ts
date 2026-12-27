import type {
  ExtraUsageBalance,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseUsageNumber } from '../usage-number'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

const SESSION_WINDOW_MINUTES = 300
const WEEKLY_WINDOW_MINUTES = 10_080
const MONTHLY_WINDOW_MINUTES = 43_200
const MAX_STATUS_PAYLOAD_CHARS = 1_000_000

export type OpenCodeGoUsageWindows = {
  session: RateLimitWindow
  weekly: RateLimitWindow
  monthly: RateLimitWindow | null
}

function parseResetsAt(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') {
    return null
  }
  const resetsAt = Date.parse(value)
  return Number.isFinite(resetsAt) ? resetsAt : null
}

function meterToWindow(meter: unknown, windowMinutes: number): RateLimitWindow | null {
  if (!isPlainRecord(meter)) {
    return null
  }
  const used = parseUsageNumber(meter.usedMicroCents)
  const limit = parseUsageNumber(meter.limitMicroCents)
  if (used === null || limit === null || limit <= 0) {
    return null
  }
  return {
    usedPercent: Math.min(100, Math.max(0, (used / limit) * 100)),
    windowMinutes,
    resetsAt: parseResetsAt(meter.resetsAt),
    resetDescription: null
  }
}

// Go usage reports status, percent and ISO resetsAt per window (routes/zen/go/v1/usage.ts).
function percentMeterToWindow(meter: unknown, windowMinutes: number): RateLimitWindow | null {
  if (
    !isPlainRecord(meter) ||
    typeof meter.percent !== 'number' ||
    !Number.isFinite(meter.percent)
  ) {
    return null
  }
  return {
    usedPercent: Math.min(100, Math.max(0, meter.percent)),
    windowMinutes,
    resetsAt: parseResetsAt(meter.resetsAt),
    resetDescription: null
  }
}

export function parseOpenCodeGoUsageApiPayload(text: string): OpenCodeGoUsageWindows | null {
  if (!text || text.length > MAX_STATUS_PAYLOAD_CHARS) {
    return null
  }
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return null
  }
  if (!isPlainRecord(payload) || !isPlainRecord(payload.usage)) {
    return null
  }
  const session = percentMeterToWindow(payload.usage.rolling, SESSION_WINDOW_MINUTES)
  const weekly = percentMeterToWindow(payload.usage.weekly, WEEKLY_WINDOW_MINUTES)
  if (!session || !weekly) {
    return null
  }
  return {
    session,
    weekly,
    monthly: percentMeterToWindow(payload.usage.monthly, MONTHLY_WINDOW_MINUTES)
  }
}

// BillingStatus uses LedgerMicroCents integer strings: 100,000,000 per USD.
export function parseOpenCodeGoBillingStatusPayload(text: string): number | null {
  if (!text || text.length > MAX_STATUS_PAYLOAD_CHARS) {
    return null
  }
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return null
  }
  if (
    !isPlainRecord(payload) ||
    payload.billingMode !== 'prepaid' ||
    payload.mode !== 'pay-as-you-go' ||
    typeof payload.balanceMicroCents !== 'string' ||
    !/^-?\d+$/.test(payload.balanceMicroCents)
  ) {
    return null
  }
  const microCents = Number(payload.balanceMicroCents)
  return Number.isSafeInteger(microCents) ? microCents / 100_000_000 : null
}

export function makeOpenCodeGoZenBalance(
  balance: number | null,
  disabledReason: string | null = null
): ExtraUsageBalance {
  return {
    balance,
    unit: 'currency',
    currencyCode: 'USD',
    enabled: balance !== null,
    disabledReason,
    spent: null,
    spendLimit: null,
    spentPercent: null,
    resetsAt: null
  }
}

export function isOpenCodeGoExplicitNoAccessPayload(text: string): boolean {
  if (!text || text.length > MAX_STATUS_PAYLOAD_CHARS) {
    return false
  }
  try {
    const payload: unknown = JSON.parse(text)
    return (
      payload === null ||
      (isPlainRecord(payload) && payload.access === null && !('error' in payload))
    )
  } catch {
    return false
  }
}

export function parseOpenCodeGoStatusPayload(text: string): OpenCodeGoUsageWindows | null {
  if (!text || text.length > MAX_STATUS_PAYLOAD_CHARS) {
    return null
  }

  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return null
  }

  if (
    !isPlainRecord(payload) ||
    !isPlainRecord(payload.access) ||
    !isPlainRecord(payload.access.meters)
  ) {
    return null
  }

  const meters = payload.access.meters
  const session = meterToWindow(meters.fiveHour, SESSION_WINDOW_MINUTES)
  const weekly = meterToWindow(meters.week, WEEKLY_WINDOW_MINUTES)
  if (!session || !weekly) {
    return null
  }

  return {
    session,
    weekly,
    monthly: meterToWindow(meters.month, MONTHLY_WINDOW_MINUTES)
  }
}

export function isOpenCodeWorkspaceId(value: string): boolean {
  return /^(org|wrk|wk)_[A-Za-z0-9]+$/.test(value)
}

export function parseOpenCodeGoWorkspaceIds(text: string): string[] {
  if (!text || text.length > MAX_STATUS_PAYLOAD_CHARS) {
    return []
  }
  try {
    const payload: unknown = JSON.parse(text)
    if (!Array.isArray(payload)) {
      return []
    }
    return payload
      .map((workspace: unknown) => (isPlainRecord(workspace) ? workspace.id : null))
      .filter((id): id is string => typeof id === 'string' && isOpenCodeWorkspaceId(id))
  } catch {
    return []
  }
}
