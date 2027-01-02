import { getDisplayedUsagePercentage } from '#shared/agent-usage/display/usage-percentage-display'
import { isProviderConfigured } from '#shared/agent-usage/display/usage-provider-configured'
import {
  getProviderDisplayName,
  getUsageWindowSections,
  type UsageWindowSection
} from '#shared/agent-usage/display/usage-provider-windows'
import { validResetAt } from '#shared/agent-usage/rate-limits/rate-limit-reset-format'
import type {
  ProviderRateLimits,
  ProviderRateLimitStatus,
  RateLimitState
} from '#shared/agent-usage/rate-limits/rate-limit-types'

export type UsageReportWindow = {
  kind: UsageWindowSection['kind']
  /** Provider pool name; set only on `bucket` windows. */
  name?: string
  windowMinutes: number
  remainingPercent: number
  resetsAt: string | null
  /** What an even spend across the window would leave; null when unknown or the reset has passed. */
  expectedRemainingPercent: number | null
  pace: 'under_pace' | 'on_pace' | 'over_pace' | null
}

export type UsageReportEntry = {
  provider: string
  name: string
  status: ProviderRateLimitStatus
  updatedAt: string | null
  /** With windows present, the latest refresh failed and they hold the last reading. */
  error: string | null
  windows: UsageReportWindow[]
}

export type UsageReport = { generatedAt: string; providers: UsageReportEntry[] }

// Claude, Codex and Antigravity first, as in the Usage view; the rest keep the snapshot's order.
const PROVIDER_KEYS = [
  'claude',
  'codex',
  'antigravity',
  'gemini',
  'opencodeGo',
  'kimi',
  'minimax',
  'grok',
  'cursor',
  'copilot',
  'zcode',
  'muse',
  'deepseek',
  'mistralVibe'
] as const satisfies readonly (keyof RateLimitState)[]

/** Remaining share within this many points of an even spend counts as on pace. */
const PACE_TOLERANCE_PERCENT = 5

function toIso(ms: number | null): string | null {
  const valid = validResetAt(ms)
  return valid === null || valid <= 0 ? null : new Date(valid).toISOString()
}

function toReportWindow(section: UsageWindowSection, now: number): UsageReportWindow[] {
  const window = section.window
  if (!window) {
    return []
  }
  const remainingPercent = getDisplayedUsagePercentage(window.usedPercent, 'remaining')
  const msLeft = (validResetAt(window.resetsAt) ?? 0) - now
  const durationMs = window.windowMinutes * 60_000
  let expectedRemainingPercent: number | null = null
  let pace: UsageReportWindow['pace'] = null
  if (msLeft > 0 && durationMs > 0) {
    // A reset farther out than one window means the window has not started draining yet.
    expectedRemainingPercent = Math.round(Math.min(msLeft / durationMs, 1) * 1000) / 10
    const ahead = remainingPercent - expectedRemainingPercent
    pace =
      Math.abs(ahead) <= PACE_TOLERANCE_PERCENT ? 'on_pace' : ahead > 0 ? 'under_pace' : 'over_pace'
  }
  return [
    {
      kind: section.kind,
      ...(section.kind === 'bucket' ? { name: section.name } : {}),
      windowMinutes: window.windowMinutes,
      remainingPercent,
      resetsAt: toIso(window.resetsAt),
      expectedRemainingPercent,
      pace
    }
  ]
}

/** The active account's reading for each provider the status bar would show. */
export function buildUsageReport(state: RateLimitState, now: number): UsageReport {
  const readings: (ProviderRateLimits | null)[] = PROVIDER_KEYS.map((key) => state[key])
  return {
    generatedAt: new Date(now).toISOString(),
    providers: readings.filter(isProviderConfigured).map((limits) => ({
      provider: limits.provider,
      name: getProviderDisplayName(limits.provider),
      status: limits.status,
      updatedAt: toIso(limits.updatedAt),
      error: limits.error,
      windows: getUsageWindowSections(limits).flatMap((section) => toReportWindow(section, now))
    }))
  }
}
