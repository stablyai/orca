import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  CLAUDE_STATUSLINE_MIN_POST_INTERVAL_SECONDS,
  type ClaudeStatusLineRateLimits
} from '../../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import {
  claudeWindowTime,
  recordClaudeWindowTime,
  isSameClaudeUsageReset,
  isSameClaudeUsageWindow,
  isStaleClaudeUsageWindow,
  mapClaudeUsageWindow
} from './claude-usage-window'
import type {
  ClaudeLiveUsageSessionReports,
  ClaudeLiveUsageWindowKind
} from './claude-live-usage-session-reports'

export type SelectedLiveClaudeWindows = {
  incomingSession: RateLimitWindow | null
  incomingWeekly: RateLimitWindow | null
  freshSession: RateLimitWindow | null
  freshWeekly: RateLimitWindow | null
  unchangedRepeat: boolean
}

export function selectLiveClaudeWindows(args: {
  event: ClaudeStatusLineRateLimits
  previous: ProviderRateLimits | null | undefined
  reporterKey: string | null
  reportHome: string | null
  hasBoundSlot: boolean
  sessionReports: ClaudeLiveUsageSessionReports
  now: number
  activityAt: number
}): SelectedLiveClaudeWindows {
  const {
    event,
    previous,
    reporterKey,
    reportHome,
    hasBoundSlot,
    sessionReports,
    now,
    activityAt
  } = args
  const incomingSession = mapClaudeUsageWindow(event.fiveHour ?? undefined, 300)
  const incomingWeekly = mapClaudeUsageWindow(event.sevenDay ?? undefined, 10080)
  const postThrottleMs = CLAUDE_STATUSLINE_MIN_POST_INTERVAL_SECONDS * 1000
  const sessionBornAt =
    typeof event.totalDurationMs === 'number' ? now - event.totalDurationMs : null

  const isFreshPostCreditDrop = (
    kind: ClaudeLiveUsageWindowKind,
    incoming: RateLimitWindow,
    current: RateLimitWindow | null | undefined
  ): boolean => {
    if (
      !current ||
      previous?.status !== 'ok' ||
      current.resetsAt === null ||
      incoming.resetsAt === null ||
      !isSameClaudeUsageReset(current.resetsAt, incoming.resetsAt) ||
      // Ignore 1-point rounding/truncation skew between OAuth integers and fractional stream frames.
      incoming.usedPercent >= current.usedPercent - 1
    ) {
      return false
    }
    const observedAt = claudeWindowTime(current)?.observedAt ?? previous.updatedAt
    const freshAfter = observedAt + postThrottleMs
    return (
      (sessionBornAt !== null && sessionBornAt > observedAt) ||
      (hasBoundSlot && reporterKey !== null && activityAt > freshAfter) ||
      sessionReports.hasProgressedSince(
        reporterKey,
        reportHome,
        kind,
        incoming,
        freshAfter,
        activityAt,
        event.apiDurationMs
      )
    )
  }

  // An idle session's older snapshot must not roll back newer account usage.
  const keepIfNewer = (
    kind: ClaudeLiveUsageWindowKind,
    incoming: RateLimitWindow | null,
    current: RateLimitWindow | null | undefined
  ): RateLimitWindow | null => {
    if (!incoming || (incoming.resetsAt !== null && incoming.resetsAt <= now)) {
      return null
    }
    // An idle post still seeds the reporter baseline below, but cannot replace a newer sample.
    if (
      current &&
      previous?.status === 'ok' &&
      activityAt < (claudeWindowTime(current)?.observedAt ?? previous.updatedAt)
    ) {
      return null
    }
    const reset = sessionReports.recordReset(reporterKey, reportHome, kind, incoming, activityAt)
    if (
      current &&
      sessionReports.isUnchanged(reporterKey, reportHome, kind, incoming, event.apiDurationMs) &&
      !isSameClaudeUsageWindow(current, incoming)
    ) {
      return null
    }
    const freshDrop = !reset && isFreshPostCreditDrop(kind, incoming, current)
    if (freshDrop) {
      sessionReports.markWindowDrop(reporterKey, reportHome, kind, incoming, activityAt)
    }
    if (
      (isStaleClaudeUsageWindow(current, incoming, now) ||
        (current && incoming.resetsAt === null && incoming.usedPercent < current.usedPercent)) &&
      !(
        (reset || freshDrop) &&
        isSameClaudeUsageReset(current?.resetsAt ?? null, incoming.resetsAt)
      )
    ) {
      return null
    }
    if (current && isSameClaudeUsageWindow(current, incoming)) {
      return current
    }
    recordClaudeWindowTime(incoming, { observedAt: activityAt })
    return incoming
  }

  const unchangedRepeat =
    reporterKey !== null &&
    (!incomingSession ||
      sessionReports.isUnchanged(
        reporterKey,
        reportHome,
        'session',
        incomingSession,
        event.apiDurationMs
      )) &&
    (!incomingWeekly ||
      sessionReports.isUnchanged(
        reporterKey,
        reportHome,
        'weekly',
        incomingWeekly,
        event.apiDurationMs
      ))
  const freshSession = keepIfNewer('session', incomingSession, previous?.session)
  const freshWeekly = keepIfNewer('weekly', incomingWeekly, previous?.weekly)
  sessionReports.remember(
    reporterKey,
    reportHome,
    {
      session: incomingSession,
      weekly: incomingWeekly,
      apiDurationMs: event.apiDurationMs
    },
    activityAt
  )
  return { incomingSession, incomingWeekly, freshSession, freshWeekly, unchangedRepeat }
}

export function reconcileLiveClaudeResetGrants(args: {
  sameLogin: boolean
  inherited: ProviderRateLimits | null
  previous: ProviderRateLimits | null | undefined
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
  fableWeekly: RateLimitWindow | null
}): ProviderRateLimits['claudeResetGrants'] {
  const { sameLogin, inherited, previous, session, weekly, fableWeekly } = args
  if (!sameLogin || !inherited?.claudeResetGrants) {
    return undefined
  }
  const liveByLimit = new Map([
    ['five_hour', [session, previous?.session]],
    ['seven_day', [weekly, previous?.weekly]],
    ['seven_day_overage_included', [fableWeekly, previous?.fableWeekly]]
  ])
  const didWindowRollOver = (
    next: RateLimitWindow | null,
    prev: RateLimitWindow | null | undefined
  ): boolean =>
    Boolean(
      next &&
      prev &&
      (next.usedPercent < prev.usedPercent ||
        (typeof prev.resetsAt === 'number' &&
          typeof next.resetsAt === 'number' &&
          next.resetsAt > prev.resetsAt + 60_000))
    )
  const didWindowReset = (
    next: RateLimitWindow | null,
    prev: RateLimitWindow | null | undefined
  ): boolean => Boolean(next && (next.usedPercent <= 0 || didWindowRollOver(next, prev)))
  const inheritedExhausted = inherited.claudeResetGrants.exhausted
  const retainedExhausted = inheritedExhausted.filter((limit) => {
    const pair = liveByLimit.get(limit)
    return !pair || (pair[0] ? !didWindowReset(pair[0], pair[1]) : !pair[1])
  })
  const clearedExhausted =
    inheritedExhausted.length > 0
      ? retainedExhausted.length === 0
      : didWindowRollOver(session, previous?.session) || didWindowRollOver(weekly, previous?.weekly)
  return {
    ...inherited.claudeResetGrants,
    exhausted: retainedExhausted,
    ...(clearedExhausted ? { atLimit: false } : {})
  }
}
