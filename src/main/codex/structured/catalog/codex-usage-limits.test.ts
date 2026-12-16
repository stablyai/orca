import { expect, it } from 'vitest'
import { CodexUsageLimits } from './codex-usage-limits'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'

// Codex writes the time in its own local zone, which is this process's zone on the same host.
const NOW = new Date(2026, 10, 22, 14, 0).getTime()

function usageLimitOf(limits: CodexUsageLimits, message = 'You’ve hit your usage limit.') {
  const fact = readAgentSessionFailureFact(
    limits.failure({ error: { message, codexErrorInfo: 'usageLimitExceeded' } })
  )
  return fact?.kind === 'usageLimitReached' ? fact.usageLimit : 'not a usage limit'
}

function report(limits: CodexUsageLimits, rateLimits: Record<string, unknown>) {
  limits.observe('notification:account/rateLimits/updated', { rateLimits })
}

function resetOf(message: string, limits = new CodexUsageLimits(() => NOW, true)) {
  const usageLimit = usageLimitOf(limits, message)
  return typeof usageLimit === 'string' ? usageLimit : usageLimit?.resetsAt
}

it("reads the reset Codex's error text names when no report gave one", () => {
  const plus =
    'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:05 PM.'
  // The text drops seconds, so the reset is read as the end of the named minute.
  expect(resetOf(plus)).toBe(new Date(2026, 10, 22, 15, 6).getTime())
  expect(resetOf('You’ve hit your usage limit. Try again at Nov 23rd, 2026 12:30 AM.')).toBe(
    new Date(2026, 10, 23, 0, 31).getTime()
  )
  expect(resetOf('You’ve hit your usage limit. Try again at Dec 1st, 2026 11:00 PM.')).toBe(
    new Date(2026, 11, 1, 23, 1).getTime()
  )
})

it('never guesses a reset the text does not name exactly', () => {
  for (const message of [
    'You’ve hit your usage limit. Try again later.',
    'You’ve hit your usage limit. Try again at Feb 30th, 2027 3:05 PM.',
    'You’ve hit your usage limit. Try again at 13:05 PM.',
    // Earlier today: not a reset still to come.
    'You’ve hit your usage limit. Try again at 9:15 AM.'
  ]) {
    expect(resetOf(message)).toBeUndefined()
  }
})

it("keeps the report's reset over the text's", () => {
  const limits = new CodexUsageLimits(() => NOW, true)
  const reported = new Date(2026, 10, 22, 16, 0).getTime()
  report(limits, {
    limitId: 'codex',
    primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: reported / 1000 }
  })
  expect(resetOf('You’ve hit your usage limit. Try again at 3:05 PM.', limits)).toBe(reported)
})

it('isolates foreign updates, keeps simultaneous account windows and credits, and resets on replacement', () => {
  const limits = new CodexUsageLimits(() => NOW, true)
  const fiveHours = { provider: 'codex', scope: 'window', minutes: 300, resetsAt: NOW + 60_000 }
  const week = { provider: 'codex', scope: 'window', minutes: 10080, resetsAt: NOW + 120_000 }
  report(limits, {
    limitId: 'codex',
    primary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: week.resetsAt / 1000 },
    secondary: { usedPercent: 100, windowDurationMins: 300, resetsAt: fiveHours.resetsAt / 1000 }
  })
  report(limits, {
    limitId: 'premium',
    primary: null,
    secondary: null,
    rateLimitReachedType: 'workspace_member_credits_depleted'
  })
  expect(usageLimitOf(limits)).toEqual({ blockers: [week, fiveHours], resetsAt: week.resetsAt })
  report(limits, { rateLimitReachedType: 'workspace_owner_credits_depleted' })
  report(limits, { limitId: 'premium', rateLimitReachedType: null })
  expect(usageLimitOf(limits, 'Try again at 3:05 PM.')).toEqual({
    blockers: [{ provider: 'codex', scope: 'credits' }, week, fiveHours]
  })
  limits.observe('notification:account/updated', {})
  expect(usageLimitOf(limits)).toBeUndefined()
})

it.each(['free', 'go'])('keeps exact monthly and missing duration fallback on %s', (planType) => {
  const limits = new CodexUsageLimits(() => NOW, false)
  for (const windowDurationMins of [43200, undefined]) {
    report(limits, { planType, primary: { usedPercent: 100, windowDurationMins } })
    expect(usageLimitOf(limits)).toEqual({
      blockers: [{ provider: 'codex', scope: 'window', minutes: 43200 }]
    })
  }
  report(limits, { primary: { usedPercent: 100, windowDurationMins: 0 } })
  expect(usageLimitOf(limits)).toEqual({})
})

it('skips a spent window that already reset', () => {
  const weekly = new Date(2026, 10, 25, 9, 0).getTime()
  const limitAfter = (sessionResetsAt: number, weeklyPercent: number) => {
    const limits = new CodexUsageLimits(() => NOW, false)
    report(limits, {
      limitId: 'codex',
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: sessionResetsAt / 1000 },
      secondary: { usedPercent: weeklyPercent, windowDurationMins: 10080, resetsAt: weekly / 1000 }
    })
    return usageLimitOf(limits)
  }
  const earlierToday = new Date(2026, 10, 22, 12, 0).getTime()
  const laterToday = new Date(2026, 10, 22, 16, 0).getTime()
  const momentsAgo = NOW - 2 * 60_000
  expect(limitAfter(earlierToday, 95)).toMatchObject({ window: 'weekly', resetsAt: weekly })
  expect(limitAfter(earlierToday, 40)).toBeUndefined()
  expect(limitAfter(laterToday, 95)).toMatchObject({ window: 'session', resetsAt: laterToday })
  expect(limitAfter(momentsAgo, 95)).toMatchObject({ window: 'weekly', resetsAt: weekly })
})

it("ignores the text's time when Codex runs elsewhere (WSL, SSH, a remote host)", () => {
  const elsewhere = new CodexUsageLimits(() => NOW, false)
  expect(resetOf('You’ve hit your usage limit. Try again at 3:05 PM.', elsewhere)).toBeUndefined()
})
