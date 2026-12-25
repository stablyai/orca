import type { RateLimitWindow } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  ClaudeLiveUsageSessionReports,
  ClaudeLiveUsageWindowKind
} from '../providers/claude/claude-live-usage-session-reports'
import {
  isSameClaudeUsageReset,
  isSameClaudeUsageWindow,
  isStaleClaudeUsageWindow
} from '../providers/claude/claude-usage-window'
import { liveSince } from './service-live-merge'

/** Who posted a status line, and what is known about when its numbers were read. */
export type ClaudeStatusLineReport = {
  reporterKey: string | null
  home: string
  now: number
  /** A launch-bound report names its account; a raw one is only scoped to the selected home. */
  boundToAccount: boolean
  /** When this login's usage was last fetched; raw reports only. */
  checkedAt: number | undefined
  sessionStartedAt: number | undefined
  turnEndedAt: number | undefined
}

/** A window that differs from the shown one because its session has not heard from the API since. */
function isOutdated(
  reports: ClaudeLiveUsageSessionReports,
  report: ClaudeStatusLineReport,
  kind: ClaudeLiveUsageWindowKind,
  incoming: RateLimitWindow,
  shown: RateLimitWindow
): boolean {
  const { reporterKey, home, now, checkedAt, sessionStartedAt, turnEndedAt } = report
  const last = reports.lastWindow(reporterKey, home, kind)
  const repeatsItself = isSameClaudeUsageWindow(last, incoming)
  if (report.boundToAccount) {
    return repeatsItself && reports.isResetWindow(home, kind, incoming, now)
  }
  if (turnEndedAt !== undefined && checkedAt !== undefined) {
    return turnEndedAt < checkedAt || (repeatsItself && turnEndedAt < (liveSince.get(shown) ?? 0))
  }
  const startedBeforeCheck =
    checkedAt !== undefined && sessionStartedAt !== undefined && sessionStartedAt < checkedAt
  const firstReport = reporterKey !== null && !last
  return repeatsItself || (startedBeforeCheck && firstReport && incoming.usedPercent < 100)
}

/** The window to show for a report, or null when it says nothing newer than the shown one. */
export function admitClaudeLiveWindow(
  reports: ClaudeLiveUsageSessionReports,
  report: ClaudeStatusLineReport,
  kind: ClaudeLiveUsageWindowKind,
  incoming: RateLimitWindow | null,
  previous: { window: RateLimitWindow | null; updatedAt: number } | null
): RateLimitWindow | null {
  const { reporterKey, home, now, sessionStartedAt } = report
  if (!incoming || (incoming.resetsAt !== null && incoming.resetsAt <= now)) {
    return null
  }
  const shown = previous?.window ?? null
  const unchanged = shown !== null && isSameClaudeUsageWindow(shown, incoming)
  if (shown && !unchanged && isOutdated(reports, report, kind, incoming, shown)) {
    return null
  }
  const redeemedReset = reports.recordReset(reporterKey, home, kind, incoming, now)
  const dropsUsage =
    isStaleClaudeUsageWindow(shown, incoming, now) ||
    (shown !== null && incoming.resetsAt === null && incoming.usedPercent < shown.usedPercent)
  const startedSincePrevious =
    sessionStartedAt !== undefined && previous !== null && sessionStartedAt > previous.updatedAt
  const mayDropUsage =
    (redeemedReset || startedSincePrevious) &&
    isSameClaudeUsageReset(shown?.resetsAt ?? null, incoming.resetsAt)
  if (dropsUsage && !mayDropUsage) {
    return null
  }
  // A retained window carries its old observation time, so a fresh report replaces it.
  const window = unchanged && shown.observedAt === undefined ? shown : incoming
  if (!liveSince.has(window)) {
    liveSince.set(window, (unchanged ? liveSince.get(shown) : undefined) ?? now)
  }
  return window
}
