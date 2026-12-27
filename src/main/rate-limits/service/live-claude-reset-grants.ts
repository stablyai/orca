import type {
  ClaudeResetGrantsState,
  ClaudeResetLimitType
} from '../../../shared/agent-usage/rate-limits/claude-reset-grants'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

type LiveClaudeWindows = Record<'session' | 'weekly' | 'fableWeekly', RateLimitWindow | null>

const WINDOW_BY_LIMIT: Partial<Record<ClaudeResetLimitType, keyof LiveClaudeWindows>> = {
  five_hour: 'session',
  seven_day: 'weekly',
  seven_day_overage_included: 'fableWeekly'
}

function didWindowRollOver(
  next: RateLimitWindow | null,
  previous: RateLimitWindow | null | undefined
): boolean {
  if (!next || !previous) {
    return false
  }
  return (
    next.usedPercent < previous.usedPercent ||
    (typeof previous.resetsAt === 'number' &&
      typeof next.resetsAt === 'number' &&
      next.resetsAt > previous.resetsAt + 60_000)
  )
}

/** Grants read earlier for this login, without the limits these live windows show as reset. */
export function liveClaudeResetGrants(
  grants: ClaudeResetGrantsState,
  live: LiveClaudeWindows,
  previous: ProviderRateLimits | null | undefined
): ClaudeResetGrantsState {
  const exhausted = grants.exhausted.filter((limit) => {
    const kind = WINDOW_BY_LIMIT[limit]
    if (!kind) {
      return true
    }
    const next = live[kind]
    return next
      ? next.usedPercent > 0 && !didWindowRollOver(next, previous?.[kind])
      : !previous?.[kind]
  })
  const noLongerAtLimit =
    grants.exhausted.length > 0
      ? exhausted.length === 0
      : didWindowRollOver(live.session, previous?.session) ||
        didWindowRollOver(live.weekly, previous?.weekly)
  return { ...grants, exhausted, ...(noLongerAtLimit ? { atLimit: false } : {}) }
}
