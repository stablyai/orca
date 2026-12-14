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

it('names the credits meter a separate bucket reports, keeping the windows that bucket omits', () => {
  const limits = new CodexUsageLimits(() => NOW, false)
  const sessionReset = new Date(2026, 10, 22, 16, 0).getTime()
  const weeklyReset = new Date(2026, 10, 25, 9, 0).getTime()
  report(limits, {
    limitId: 'codex',
    primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: sessionReset / 1000 },
    secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: weeklyReset / 1000 }
  })
  report(limits, {
    limitId: 'premium',
    primary: null,
    secondary: null,
    rateLimitReachedType: 'workspace_member_credits_depleted'
  })
  expect(
    usageLimitOf(
      limits,
      'Your workspace is out of credits. Ask your workspace owner to refill in order to continue.'
    )
  ).toMatchObject({ window: 'credits', resetsAt: sessionReset })
  // The next codex report names its own meter again, so the credit label does not stick.
  report(limits, {
    limitId: 'codex',
    primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: sessionReset / 1000 },
    rateLimitReachedType: null
  })
  expect(usageLimitOf(limits)).toMatchObject({ window: 'session' })
})

it('drops the credits label once another bucket reports a clear reached type', () => {
  const limits = new CodexUsageLimits(() => NOW, false)
  const sessionReset = new Date(2026, 10, 22, 16, 0).getTime()
  report(limits, {
    limitId: 'codex',
    primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: sessionReset / 1000 }
  })
  report(limits, { limitId: 'premium', rateLimitReachedType: 'workspace_member_credits_depleted' })
  report(limits, { limitId: 'other' })
  expect(usageLimitOf(limits)).toMatchObject({ window: 'credits' })
  report(limits, { limitId: 'other', rateLimitReachedType: null })
  expect(usageLimitOf(limits)).toMatchObject({ window: 'session' })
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
  expect(limitAfter(earlierToday, 95)).toEqual({ window: 'weekly', resetsAt: weekly })
  expect(limitAfter(earlierToday, 40)).toBeUndefined()
  expect(limitAfter(laterToday, 95)).toEqual({ window: 'session', resetsAt: laterToday })
  expect(limitAfter(momentsAgo, 95)).toEqual({ window: 'weekly', resetsAt: weekly })
})

it("ignores the text's time when Codex runs elsewhere (WSL, SSH, a remote host)", () => {
  const elsewhere = new CodexUsageLimits(() => NOW, false)
  expect(resetOf('You’ve hit your usage limit. Try again at 3:05 PM.', elsewhere)).toBeUndefined()
})
