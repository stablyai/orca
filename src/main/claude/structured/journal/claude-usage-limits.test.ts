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

// The 5-hour quota sentence as the CLI wraps it behind its 429 prefix, plus gateway labels.
const FIVE_HOUR_LINE = "You've hit your 5-hour limit · resets 1:30pm (UTC)"
const JAN = Date.parse('2026-01-15T12:00:00.000Z')
const fiveHourLimit = {
  window: 'session',
  resetsAt: Date.parse('2026-01-15T13:30:00.000Z'),
  blockers: [{ provider: 'claude', scope: '5h', resetsAt: Date.parse('2026-01-15T13:30:00.000Z') }]
}

it.each([
  FIVE_HOUR_LINE,
  `API Error: Request rejected (429) · ${FIVE_HOUR_LINE}`,
  `API Error: Request rejected (429) · Example Gateway: Claude Code: ${FIVE_HOUR_LINE} (HTTP 429, rate_limit_error)`
])('reads a five-hour quota behind the CLI 429 wrapper and gateway labels', (text) => {
  const row = new ClaudeUsageLimits().result({ ...pooledResult, result: text }, JAN, true, null)
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: { resetsAt: Date.parse('2026-01-15T13:30:00.000Z') }
  })
  expect(row?.failure.usageLimit).toEqual(fiveHourLimit)
})

it('reads a wrapped quota line on an untyped rate_limit assistant frame', () => {
  const row = new ClaudeUsageLimits().assistant(
    limitAssistant(`API Error: Request rejected (429) · ${FIVE_HOUR_LINE}`),
    JAN
  )
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: { resetsAt: Date.parse('2026-01-15T13:30:00.000Z') }
  })
})

it('still leaves a wrapped 429 that names no quota alone', () => {
  const row = new ClaudeUsageLimits().result(
    {
      ...pooledResult,
      result: 'API Error: Request rejected (429) · Example Gateway: Claude Code: overloaded'
    },
    JAN,
    true,
    null
  )
  expect(row).toBeNull()
})

it('never reads a wrapped quota line once the turn typed another cause', () => {
  const row = new ClaudeUsageLimits().assistant(
    {
      ...limitAssistant(`API Error: Request rejected (429) · ${FIVE_HOUR_LINE}`),
      api_error: 'authentication_failed'
    },
    JAN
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

it('keeps the Fable blocker through the assistant and failed result limit lines', () => {
  const limits = new ClaudeUsageLimits()
  const attempt = {}
  const turn = { usageLimitAttempt: attempt, isOpen: true, usageLimitEvidence: null }
  const text = "You've hit your Fable limit · resets Oct 17 at 3am (UTC)"
  const resetsAt = Date.parse('2026-10-17T03:00:00Z')
  const expected = {
    window: 'weeklyModel',
    resetsAt,
    blockers: [{ provider: 'claude', scope: 'fableWeekly', resetsAt }]
  }
  const row = limits.assistant(
    {
      ...limitAssistant(text),
      api_error: 'usage_limit_reached',
      api_error_params: rejection('seven_day_overage_included', 'rejected', resetsAt / 1000)
    },
    NOW,
    turn
  )
  expect(row?.failure.usageLimit).toEqual(expected)
  const result = limits.result(
    { result: text },
    NOW,
    true,
    turn.usageLimitEvidence,
    undefined,
    attempt
  )
  expect(result?.failure.usageLimit).toEqual(expected)
})

it.each([
  ['Opus', 'seven_day_opus'],
  ['Sonnet', 'seven_day_sonnet']
])(
  'keeps the %s weekly blocker through the assistant and failed result limit lines',
  (model, meter) => {
    const limits = new ClaudeUsageLimits()
    const attempt = {}
    const turn = { usageLimitAttempt: attempt, isOpen: true, usageLimitEvidence: null }
    const text = `You've hit your ${model} limit · resets Oct 17 at 3am (UTC)`
    const resetsAt = Date.parse('2026-10-17T03:00:00Z')
    const expected = {
      window: 'weeklyModel',
      resetsAt,
      blockers: [{ provider: 'claude', scope: 'ordinaryWeekly', resetsAt }]
    }
    const row = limits.assistant(limitAssistant(text), NOW, turn)
    expect(row?.failure.usageLimit).toEqual(expected)
    const result = limits.result(
      { result: text },
      NOW,
      true,
      turn.usageLimitEvidence,
      undefined,
      attempt
    )
    expect(result?.failure.usageLimit).toEqual(expected)
    limits.observe(rejection(meter, 'allowed'), NOW, attempt)
    expect(
      limits.result({}, NOW, true, { cause: 'quota' }, undefined, attempt)?.failure.usageLimit
    ).toEqual({})
  }
)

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

it('does not unwrap a remainder that is no quota line, even behind the CLI prefix', () => {
  // The question mark turns the rest into prose; the legacy meter has no end anchor, so
  // only validating the whole remainder as a line keeps this from reading as a five-hour quota.
  const row = new ClaudeUsageLimits().result(
    {
      ...pooledResult,
      result:
        "API Error: Request rejected (429) · You've hit your 5-hour limit? No, this request was overloaded."
    },
    JAN,
    true,
    null
  )
  expect(row).toBeNull()
})

it("reads an older gateway-labelled CLI's limit line with its reset epoch", () => {
  const row = new ClaudeUsageLimits().assistant(
    limitAssistant(
      'API Error: Request rejected (429) · Example Gateway: Claude Code: Claude AI usage limit reached|1768483800 (HTTP 429, rate_limit_error)'
    ),
    Date.parse('2026-01-15T12:00:00.000Z')
  )
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: { resetsAt: 1768483800 * 1000 }
  })
})

it('counts gateway labels once, so a split four-label run stays rejected', () => {
  // Three labels for the HIT sentence plus one more before the legacy line must not pass by
  // spending the three-label budget twice.
  const row = new ClaudeUsageLimits().assistant(
    limitAssistant(
      "API Error: Request rejected (429) · A: B: C: You've hit your gateway: Claude AI usage limit reached|1768483800 (HTTP 429, rate_limit_error)"
    ),
    Date.parse('2026-01-15T12:00:00.000Z')
  )
  expect(row).toBeNull()
})

it('still reads a legacy line behind three gateway labels', () => {
  const row = new ClaudeUsageLimits().assistant(
    limitAssistant(
      'Example Gateway: Claude Code: Relay: Claude AI usage limit reached|1768483800 (HTTP 429, rate_limit_error)'
    ),
    Date.parse('2026-01-15T12:00:00.000Z')
  )
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: { resetsAt: 1768483800 * 1000 }
  })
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

const errorResult = (result: string, fields: Record<string, unknown> = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: true,
  result,
  ...fields
})

it.each([
  { api_error_status: 429, terminal_reason: 'api_error' },
  { terminal_reason: 'api_error' },
  { api_error_status: 429 },
  {}
])('leaves a plain untyped 429 throttle without limit evidence alone (%o)', (fields) => {
  const limits = new ClaudeUsageLimits()
  const attempt = {}
  const turn = { usageLimitAttempt: attempt, isOpen: true, usageLimitEvidence: null }
  expect(limits.assistant(limitAssistant('API Error: 429 Too Many Requests'), NOW, turn)).toBeNull()
  expect(turn.usageLimitEvidence).toEqual({ cause: 'untyped' })
  expect(
    limits.result(
      errorResult('API Error: 429 Too Many Requests', fields),
      NOW,
      true,
      turn.usageLimitEvidence,
      undefined,
      attempt
    )
  ).toBeNull()
})

it('still classifies untyped rate limits with meter, refusal, or limit-line evidence and explicit quota without a meter', () => {
  const fields = { api_error_status: 429, terminal_reason: 'api_error' }

  const meterLimits = new ClaudeUsageLimits()
  const meterTurn = { usageLimitAttempt: {}, isOpen: true, usageLimitEvidence: null }
  expect(meterLimits.assistant(limitAssistant('API Error: 429'), NOW, meterTurn)).toBeNull()
  meterLimits.observe(
    rejection('five_hour', 'rejected', NOW / 1000 + 3600),
    NOW,
    meterTurn.usageLimitAttempt
  )
  const meterRow = meterLimits.result(
    errorResult('API Error: 429', fields),
    NOW,
    true,
    meterTurn.usageLimitEvidence,
    undefined,
    meterTurn.usageLimitAttempt
  )
  expect(readAgentSessionFailureFact(meterRow?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: {
      window: 'session',
      resetsAt: NOW + 3_600_000,
      blockers: [{ provider: 'claude', scope: '5h', resetsAt: NOW + 3_600_000 }]
    }
  })

  const refusalLimits = new ClaudeUsageLimits()
  const refusal = refusalLimits.assistant(
    limitAssistant('You’ve hit your session limit · resets 2am (UTC)'),
    NOW
  )!
  const refusalRow = refusalLimits.result(errorResult('API Error: 429', fields), NOW, true, {
    cause: 'untyped',
    refusal
  })
  expect(readAgentSessionFailureFact(refusalRow?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: refusal.failure.usageLimit
  })

  const lineLimits = new ClaudeUsageLimits()
  const lineTurn = { usageLimitAttempt: {}, isOpen: true, usageLimitEvidence: null }
  expect(lineLimits.assistant(limitAssistant('API Error: 429'), NOW, lineTurn)).toBeNull()
  const lineRow = lineLimits.result(
    errorResult('You’ve hit your session limit · resets 2am (UTC)', fields),
    NOW,
    true,
    lineTurn.usageLimitEvidence,
    undefined,
    lineTurn.usageLimitAttempt
  )
  expect(readAgentSessionFailureFact(lineRow?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: {
      window: 'session',
      resetsAt: NOW + 7_200_000,
      blockers: [{ provider: 'claude', scope: '5h', resetsAt: NOW + 7_200_000 }]
    }
  })

  const quotaRow = new ClaudeUsageLimits().result(
    errorResult('Usage limit reached', fields),
    NOW,
    true,
    { cause: 'quota' }
  )
  expect(readAgentSessionFailureFact(quotaRow?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: {}
  })
})
