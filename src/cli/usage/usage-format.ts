import { WEEKLY_WINDOW_MINUTES } from '#shared/agent-usage/display/usage-provider-windows'
import { formatResetDuration } from '#shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatWindowLabel } from '#shared/agent-usage/rate-limits/rate-limit-window-label'
import type { UsageReport, UsageReportEntry, UsageReportWindow } from './usage-report'

function windowLabel(window: UsageReportWindow): string {
  if (window.kind === 'bucket') {
    return window.name ?? 'pool'
  }
  if (window.kind === 'fableWeekly') {
    return 'Fable 7d'
  }
  if (window.kind === 'mcp') {
    return 'MCP'
  }
  // The status bar's "wk" reads as a unit only next to a bar; spell the week out here.
  if (window.windowMinutes === WEEKLY_WINDOW_MINUTES) {
    return '7d'
  }
  return window.windowMinutes > 0 ? formatWindowLabel(window.windowMinutes) : window.kind
}

function resetText(window: UsageReportWindow, now: number): string {
  if (window.resetsAt === null) {
    return ''
  }
  const msLeft = Date.parse(window.resetsAt) - now
  return msLeft > 0 ? `resets in ${formatResetDuration(msLeft)}` : 'reset since this reading'
}

function formatEntry(entry: UsageReportEntry, now: number): string {
  const ageMs = entry.updatedAt === null ? null : now - Date.parse(entry.updatedAt)
  const age =
    ageMs === null
      ? ''
      : ageMs < 60_000
        ? '  updated just now'
        : `  updated ${formatResetDuration(ageMs)} ago`
  const labels = entry.windows.map(windowLabel)
  const width = Math.max(...labels.map((label) => label.length))
  const lines = entry.windows.map((window, index) =>
    [
      labels[index].padEnd(width),
      `${String(window.remainingPercent).padStart(3)}% left`,
      resetText(window, now),
      window.pace?.replace('_', ' ')
    ]
      .filter(Boolean)
      .join('  ')
  )
  if (entry.error) {
    lines.push(`${lines.length ? 'Latest refresh failed' : 'No usage reading'}: ${entry.error}`)
  } else if (lines.length === 0) {
    // Some providers report only a balance.
    lines.push('No percentage usage windows.')
  }
  return [`${entry.name}${age}`, ...lines.map((line) => `  ${line}`)].join('\n')
}

export function formatUsageReport(report: UsageReport): string {
  const now = Date.parse(report.generatedAt)
  return (
    report.providers.map((entry) => formatEntry(entry, now)).join('\n\n') ||
    'No usage readings on this Orca host.'
  )
}
