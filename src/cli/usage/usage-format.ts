import { WEEKLY_WINDOW_MINUTES } from '#shared/agent-usage/display/usage-provider-windows'
import { formatResetDuration } from '#shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatWindowLabel } from '#shared/agent-usage/rate-limits/rate-limit-window-label'
import type { UsageReport, UsageReportEntry, UsageReportWindow } from './usage-report'

const PACE_TEXT = {
  under_pace: 'under pace',
  on_pace: 'on pace',
  over_pace: 'over pace'
} as const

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
  return window.windowMinutes === WEEKLY_WINDOW_MINUTES
    ? '7d'
    : window.windowMinutes > 0
      ? formatWindowLabel(window.windowMinutes)
      : window.kind
}

function resetText(window: UsageReportWindow, now: number): string {
  if (window.resetPassed) {
    return 'reset since this reading'
  }
  if (window.resetsAt === null) {
    return ''
  }
  return `resets in ${formatResetDuration(Date.parse(window.resetsAt) - now)}`
}

function readingAge(entry: UsageReportEntry, now: number): string {
  if (entry.updatedAt === null) {
    return ''
  }
  const ageMs = now - Date.parse(entry.updatedAt)
  return ageMs < 60_000 ? 'updated just now' : `updated ${formatResetDuration(ageMs)} ago`
}

function entryHeading(entry: UsageReportEntry, now: number): string {
  const account = entry.active ? 'active' : `account ${entry.accountId ?? 'unknown'}`
  const marks = [account, entry.selected ? 'selected for launches' : ''].filter(Boolean)
  const age = readingAge(entry, now)
  return `${entry.name} (${marks.join(', ')})${age ? `  ${age}` : ''}`
}

function noReadingText(entry: UsageReportEntry): string {
  if (entry.status === 'fetching') {
    return 'Reading usage now.'
  }
  // Some providers report only a balance, so a good reading can have no windows.
  if (entry.status === 'ok' && !entry.error) {
    return 'No percentage usage windows.'
  }
  return `No usage reading${entry.error ? `: ${entry.error}` : '.'}`
}

function formatEntry(entry: UsageReportEntry, now: number): string {
  const lines = [entryHeading(entry, now)]
  if (entry.windows.length === 0) {
    lines.push(`  ${noReadingText(entry)}`)
    return lines.join('\n')
  }
  const labels = entry.windows.map(windowLabel)
  const width = Math.max(...labels.map((label) => label.length))
  entry.windows.forEach((window, index) => {
    const parts = [
      labels[index].padEnd(width),
      `${String(window.remainingPercent).padStart(3)}% left`,
      resetText(window, now),
      window.pace ? PACE_TEXT[window.pace] : ''
    ].filter(Boolean)
    lines.push(`  ${parts.join('  ')}`)
  })
  if (entry.stale) {
    lines.push(`  Last reading; the latest refresh failed${entry.error ? `: ${entry.error}` : '.'}`)
  }
  return lines.join('\n')
}

export function formatUsageReport(report: UsageReport): string {
  if (report.providers.length === 0) {
    return 'No usage readings on this Orca host.'
  }
  const now = Date.parse(report.generatedAt)
  return report.providers.map((entry) => formatEntry(entry, now)).join('\n\n')
}
