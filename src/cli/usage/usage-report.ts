import type {
  ProviderRateLimits,
  RateLimitState
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getProviderDisplayName,
  getUsageWindowSections,
  type UsageWindowSection
} from '../../shared/agent-usage/display/usage-provider-windows'
import { getUsagePace, type UsagePace } from '../../shared/agent-usage/display/usage-pace'
import { formatResetDuration } from '../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatWindowLabel } from '../../shared/agent-usage/rate-limits/rate-limit-window-label'

export type UsageReportWindow = {
  kind: UsageWindowSection['kind']
  /** Present for per-model buckets, which have no fixed kind label. */
  name?: string
  windowMinutes: number
  usedPercent: number
  resetsAt: number | null
  /** Null until the window has run long enough to read a burn rate, or when its timing is unknown. */
  pace: UsagePace | null
}

export type UsageReportProvider = {
  provider: string
  name: string
  status: ProviderRateLimits['status']
  updatedAt: number
  error: string | null
  windows: UsageReportWindow[]
}

export type UsageReport = {
  /** The instant pace was computed against; `runsOutInMs` counts from here. */
  generatedAt: number
  providers: UsageReportProvider[]
}

// Why: scan values instead of naming keys so a provider a newer host adds still shows up.
function isProviderRateLimits(value: unknown): value is ProviderRateLimits {
  return (
    typeof value === 'object' &&
    value !== null &&
    'provider' in value &&
    typeof value.provider === 'string' &&
    'session' in value &&
    'weekly' in value
  )
}

export function buildUsageReport(rateLimits: RateLimitState, now: number): UsageReport {
  const providers = Object.values(rateLimits)
    .filter(isProviderRateLimits)
    .map((p) => ({
      provider: p.provider,
      name: getProviderDisplayName(p.provider),
      status: p.status,
      updatedAt: p.updatedAt,
      error: p.error,
      windows: getUsageWindowSections(p).flatMap((section): UsageReportWindow[] =>
        section.window
          ? [
              {
                kind: section.kind,
                ...(section.kind === 'bucket' ? { name: section.name } : {}),
                windowMinutes: section.window.windowMinutes,
                usedPercent: section.window.usedPercent,
                resetsAt: section.window.resetsAt,
                pace: getUsagePace(section.window, now)
              }
            ]
          : []
      )
    }))
    // Unavailable with nothing reported means not set up; an error such as an expired sign-in stays.
    .filter((p) => p.status !== 'unavailable' || p.windows.length > 0)
  return { generatedAt: now, providers }
}

const KIND_LABELS: Record<Exclude<UsageWindowSection['kind'], 'bucket' | 'session'>, string> = {
  weekly: 'Weekly',
  fableWeekly: 'Fable',
  monthly: 'Monthly',
  plan: 'Plan',
  mcp: 'MCP'
}

function windowLabel(window: UsageReportWindow): string {
  if (window.kind === 'bucket') {
    return window.name ?? 'Bucket'
  }
  if (window.kind === 'session') {
    return window.windowMinutes > 0 ? formatWindowLabel(window.windowMinutes) : 'Session'
  }
  return KIND_LABELS[window.kind]
}

function formatPace(pace: UsagePace): string {
  const delta =
    pace.stage === 'on-pace'
      ? 'on pace'
      : `${pace.displayDeltaPercent}% in ${pace.stage === 'deficit' ? 'deficit' : 'reserve'}`
  if (pace.willLastToReset) {
    return `${delta}, lasts until reset`
  }
  return pace.runsOutInMs === null || pace.runsOutInMs <= 0
    ? `${delta}, runs out now`
    : `${delta}, runs out in ${formatResetDuration(pace.runsOutInMs)}`
}

function formatWindow(window: UsageReportWindow, now: number): string {
  const parts = [`${Math.round(window.usedPercent)}% used`]
  if (window.resetsAt !== null) {
    parts.push(`resets in ${formatResetDuration(window.resetsAt - now)}`)
  }
  if (window.pace) {
    parts.push(formatPace(window.pace))
  }
  return `  ${windowLabel(window)}: ${parts.join(' · ')}`
}

export function formatUsageReport(report: UsageReport): string {
  if (report.providers.length === 0) {
    return 'No provider usage on this Orca host.'
  }
  return report.providers
    .map((provider) => {
      const lines = provider.windows.map((window) => formatWindow(window, report.generatedAt))
      if (provider.error) {
        lines.push(`  ${provider.error}`)
      } else if (lines.length === 0) {
        lines.push('  No usage data yet.')
      }
      return [provider.name, ...lines].join('\n')
    })
    .join('\n\n')
}
