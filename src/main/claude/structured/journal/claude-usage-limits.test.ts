import { expect, it } from 'vitest'
import { ClaudeUsageLimits } from './claude-usage-limits'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'

const NOW = Date.parse('2026-10-15T00:00:00.000Z')
const POOLED_TEXT =
  'API Error: Request rejected (429) · All available accounts have exhausted a shared session or weekly usage limit. Remaining model-specific capacity (including Fable) cannot be used until a shared limit resets. Earliest reset at 2026-10-15T01:39:59.530Z.'

// The result frame a pooled-accounts 429 ends a turn with, as logged (trimmed to what is read).
const pooledResult = {
  type: 'result',
  subtype: 'success',
  is_error: true,
  api_error_status: 429,
  terminal_reason: 'api_error',
  result: POOLED_TEXT
}

it('reads a pooled-accounts 429 as a usage limit with its earliest reset', () => {
  const row = new ClaudeUsageLimits().result(pooledResult, NOW, true, null)
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: { resetsAt: Date.parse('2026-10-15T01:39:59.530Z') }
  })
})

it('keeps a typed non-quota cause over a pooled 429 line', () => {
  const row = new ClaudeUsageLimits().result(pooledResult, NOW, true, { cause: 'other' })
  expect(row).toBeNull()
})

it('leaves an ordinary 429 that names no limit alone', () => {
  const row = new ClaudeUsageLimits().result(
    { ...pooledResult, result: 'API Error: Request rejected (429) · overloaded' },
    NOW,
    true,
    { cause: 'other' }
  )
  expect(row).toBeNull()
})

it("prefers the pool's earliest reset over an older rejection still cached", () => {
  const limits = new ClaudeUsageLimits()
  // A session limit rejected earlier, resetting later than the pool says it frees up.
  limits.observe(
    {
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: NOW / 1000 + 4 * 3600
      }
    },
    NOW
  )
  const row = limits.result(pooledResult, NOW, true, null)
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    usageLimit: { resetsAt: Date.parse('2026-10-15T01:39:59.530Z') }
  })
})

// The assistant frame a subscription limit ends a turn with when the CLI sends no typed api_error.
const limitAssistant = (text: string) => ({
  type: 'assistant',
  error: 'rate_limit',
  parent_tool_use_id: null,
  message: { content: [{ type: 'text', text }] }
})

it.each([
  [-1, 7200],
  [3600, 3600]
])('merges a CLI reset after pruning cached reset %+i', (cached, expected) => {
  const limits = new ClaudeUsageLimits()
  const attempt = {}
  limits.observe(rejection('five_hour', 'rejected', NOW / 1000 + cached), NOW - 2000, attempt)
  const row = limits.assistant(
    limitAssistant('You’ve hit your session limit · resets 2am (UTC)'),
    NOW,
    {
      usageLimitAttempt: attempt,
      isOpen: true,
      usageLimitEvidence: null
    }
  )
  expect(row?.failure.usageLimit).toEqual({
    window: 'session',
    resetsAt: NOW + expected * 1000,
    blockers: [{ provider: 'claude', scope: '5h', resetsAt: NOW + expected * 1000 }]
  })
})

it('reads the reset from the line itself when no rejection was seen, in the zone it names', () => {
  // NOW is 8pm in New York, so 3pm there is the next afternoon.
  const row = new ClaudeUsageLimits().assistant(
    limitAssistant('You’ve hit your session limit · resets 3pm (America/New_York)'),
    NOW
  )
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: { window: 'session', resetsAt: Date.parse('2026-10-15T19:00:00.000Z') }
  })
})

it('reads a reset a few days out, with its minutes', () => {
  const row = new ClaudeUsageLimits().assistant(
    limitAssistant("You've hit your weekly limit · resets Oct 17, 9:30am (America/New_York)"),
    NOW
  )
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    usageLimit: { window: 'weekly', resetsAt: Date.parse('2026-10-17T13:30:00.000Z') }
  })
})

it('reads a reset the CLI names as a day at a time', () => {
  const row = new ClaudeUsageLimits().assistant(
    limitAssistant("You've hit your weekly limit · resets Oct 17 at 3am (America/New_York)"),
    NOW
  )
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    usageLimit: { window: 'weekly', resetsAt: Date.parse('2026-10-17T07:00:00.000Z') }
  })
})

it("never lets the result's limit line override a login failure the turn already typed", () => {
  const row = new ClaudeUsageLimits().result(
    { type: 'result', is_error: true, result: "You've hit your limit · resets 3pm" },
    NOW,
    true,
    { cause: 'other' }
  )
  expect(row).toBeNull()
})

it("reads an older CLI's limit line with its reset epoch", () => {
  const row = new ClaudeUsageLimits().assistant(
    limitAssistant(`Claude AI usage limit reached|${NOW / 1000 + 7200}`),
    NOW
  )
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: { resetsAt: NOW + 7200 * 1000 }
  })
})

it('leaves prose about limits that is no rate-limit error alone', () => {
  const row = new ClaudeUsageLimits().assistant(
    {
      ...limitAssistant("You've hit your limit on retries, so I stopped."),
      error: undefined
    },
    NOW
  )
  expect(row).toBeNull()
})

const rejection = (rateLimitType: string, status = 'rejected', resetsAt?: number) => ({
  type: 'rate_limit_event',
  rate_limit_info: { rateLimitType, status, resetsAt }
})

it('clears an attempt rejection and keeps child and successive attempt evidence isolated', () => {
  const limits = new ClaudeUsageLimits()
  const attempt = {}
  const turn = { usageLimitAttempt: attempt, isOpen: true, usageLimitEvidence: null }
  limits.observe(rejection('five_hour', 'rejected', NOW / 1000 + 60), NOW, attempt)
  limits.assistant(
    {
      ...limitAssistant('child'),
      parent_tool_use_id: 'child-parent',
      api_error: 'usage_limit_reached',
      api_error_params: { rate_limit_info: rejection('seven_day_overage_included').rate_limit_info }
    },
    NOW,
    turn
  )
  expect(limits.result({}, NOW, false, null, {}, attempt)?.failure).toMatchObject({
    usageLimit: { blockers: [{ provider: 'claude', scope: '5h', resetsAt: NOW + 60_000 }] }
  })
  expect(limits.result({}, NOW, false, null, {}, {})).toBeNull()
  expect(limits.result({}, NOW + 60_000, false, null, {}, attempt)).toBeNull()
  limits.observe(rejection('five_hour'), NOW, attempt)
  limits.observe(rejection('five_hour', 'allowed_warning'), NOW, attempt)
  expect(limits.result({}, NOW, false, null, {}, attempt)).toBeNull()
})

it('retains distinct unknown rejection times conservatively', () => {
  const limits = new ClaudeUsageLimits()
  const attempt = {}
  limits.observe(rejection('future_meter_a'), NOW, attempt)
  limits.observe(rejection('future_meter_b', 'rejected', NOW / 1000 + 60), NOW, attempt)
  limits.observe(rejection('five_hour', 'rejected', NOW / 1000 + 120), NOW, attempt)
  const row = limits.result({}, NOW, true, { cause: 'quota' }, undefined, attempt)
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: {}
  })
  expect(readAgentSessionFailureFact(row?.failure)?.usageLimit?.resetsAt).toBeUndefined()
})

it('keeps each ordinary weekly rejection until its own raw meter allows work', () => {
  const limits = new ClaudeUsageLimits()
  const attempt = {}
  limits.observe(rejection('seven_day_opus', 'rejected', NOW / 1000 + 120), NOW, attempt)
  limits.observe(rejection('seven_day_sonnet', 'rejected', NOW / 1000 + 60), NOW, attempt)
  const read = () =>
    limits.result({}, NOW, true, { cause: 'quota' }, undefined, attempt)?.failure.usageLimit
  const expected = {
    window: 'weeklyModel',
    resetsAt: NOW + 120_000,
    blockers: [{ provider: 'claude', scope: 'ordinaryWeekly', resetsAt: NOW + 120_000 }]
  }
  expect(read()).toEqual(expected)
  limits.observe(rejection('seven_day_sonnet', 'allowed'), NOW, attempt)
  expect(read()).toEqual(expected)
})

it('resolves the next exact wall-clock reset across calendar and clock changes', () => {
  const cases = [
    ['2026-11-01T05:29Z', '1:30am (America/New_York)', '2026-11-01T05:30Z'],
    ['2026-11-01T05:30Z', '1:30am (America/New_York)', '2026-11-01T06:30Z'],
    ['2026-11-01T05:45Z', '1:30am (America/New_York)', '2026-11-01T06:30Z'],
    ['2026-11-01T05:45Z', 'Nov 1, 1:30am (America/New_York)', '2026-11-01T06:30Z'],
    ['2026-11-01T06:31Z', '1:30am (America/New_York)', '2026-11-02T06:30Z'],
    ['2026-11-01T06:31Z', 'Nov 1, 1:30am (America/New_York)', undefined],
    ['2026-04-04T14:55Z', '1:45am (Australia/Lord_Howe)', '2026-04-04T15:15Z'],
    ['2026-10-25T00:45Z', '2:30am (Europe/Berlin)', '2026-10-25T01:30Z'],
    ['2026-03-08T06:00Z', '2:30am (America/New_York)', undefined],
    ['2026-03-08T07:29Z', '2:30am (America/New_York)', undefined],
    ['2026-03-08T07:30Z', '2:30am (America/New_York)', '2026-03-09T06:30Z'],
    ['2026-03-08T07:30Z', 'Mar 8 at 2:30am (America/New_York)', undefined],
    ['2026-02-28T00:00Z', 'Feb 30, 1:30am (UTC)', undefined],
    ['2026-04-30T00:00Z', 'Apr 31, 1:30am (UTC)', undefined],
    ['2026-12-31T02:00Z', '1:30am (UTC)', '2027-01-01T01:30Z'],
    ['2026-11-01T05:45Z', '1:30am (America/Unknown)', undefined],
    ['2026-11-01T05:45Z', '13:30am (UTC)', undefined]
  ] as const

  for (const [observedAt, reset, expected] of cases) {
    const row = new ClaudeUsageLimits().assistant(
      limitAssistant(`You’ve hit your session limit · resets ${reset}`),
      Date.parse(observedAt)
    )
    const fact = readAgentSessionFailureFact(row?.failure)
    expect(fact?.kind).toBe('usageLimitReached')
    expect
      .soft(fact?.usageLimit?.resetsAt, `${observedAt} with reset ${reset}`)
      .toBe(expected ? Date.parse(expected) : undefined)
  }
})
