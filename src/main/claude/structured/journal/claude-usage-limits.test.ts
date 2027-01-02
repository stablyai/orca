import { expect, it } from 'vitest'
import { ClaudeUsageLimits } from './claude-usage-limits'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'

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

const FIVE_HOUR_LINE = "You've hit your 5-hour limit · resets 1:30pm (UTC)"
const JAN = Date.parse('2026-01-15T12:00:00.000Z')
const JAN_RESET = Date.parse('2026-01-15T13:30:00.000Z')
const fiveHourLimit = {
  window: 'session',
  resetsAt: JAN_RESET,
  blockers: [{ provider: 'claude', scope: '5h', resetsAt: JAN_RESET }]
}

it.each([
  FIVE_HOUR_LINE,
  `API Error: Request rejected (429) · ${FIVE_HOUR_LINE}`,
  `API Error: Request rejected (429) · HTTP 429: ${FIVE_HOUR_LINE}`,
  `API Error: Request rejected (429) · Example Gateway: ${FIVE_HOUR_LINE} (HTTP 429, rate_limit_error)`,
  `API Error: Request rejected (429) · Example Gateway: Claude Code: ${FIVE_HOUR_LINE} (HTTP 429, rate_limit_error)`,
  `API Error: Request rejected (429) · Edge: Example Gateway: Claude Code: ${FIVE_HOUR_LINE} (HTTP 429, rate_limit_error)`
])('reads a five-hour limit behind the CLI 429 wrapper and 0-3 gateway labels (%s)', (text) => {
  const resultRow = new ClaudeUsageLimits().result(
    { ...pooledResult, result: text },
    JAN,
    true,
    null
  )
  expect(readAgentSessionFailureFact(resultRow?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: fiveHourLimit
  })
  const assistantRow = new ClaudeUsageLimits().assistant(limitAssistant(text), JAN)
  expect(readAgentSessionFailureFact(assistantRow?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: fiveHourLimit
  })
})

it.each([
  "Proxy: You've hit your weekly limit (HTTP 503)",
  `Example Gateway: Claude Code: ${FIVE_HOUR_LINE} (HTTP 429, rate_limit_error)`,
  'Example Gateway: Claude Code: Relay: Claude AI usage limit reached|1768483800 (HTTP 429, rate_limit_error)',
  "API Error: Request rejected (429) · Proxy: You've hit your weekly limit (HTTP 503)",
  `API Error: Request rejected (429) · Proxy: ${FIVE_HOUR_LINE} (HTTP 503)`,
  `API Error: Request rejected (429) · Example Gateway: Claude Code: ${FIVE_HOUR_LINE}\ngateway: (reset after 14m47s) (HTTP 503, api_error).`,
  'API Error: Request rejected (429) · Example Gateway: Claude Code: overloaded\ngateway: (reset after 14m47s) (HTTP 429, rate_limit_error)',
  `API Error: Request rejected (429) · Example Gateway: Claude Code: ${FIVE_HOUR_LINE}\nPlease retry later (HTTP 429, rate_limit_error)`,
  `API Error: Request rejected (429) · Example Gateway: Claude Code: ${FIVE_HOUR_LINE} (out of its allowance: until later) extra text (HTTP 429, rate_limit_error)`,
  "API Error: Request rejected (429) · Example Gateway: You've hit your rate limit. (HTTP 429, rate_limit_error)",
  "API Error: Request rejected (429) · You've hit your daily request limit.",
  "API Error: Request rejected (429) · You've hit your session limit · /status for details",
  "API Error: Request rejected (429) · HTTP 503: You've hit your weekly limit",
  "API Error: Request rejected (429) · Gateway (HTTP 503): You've hit your weekly limit",
  "API Error: Request rejected (429) · Overloaded, last error: You've hit your weekly limit",
  'API Error: Request rejected (429) · Example Gateway: Claude Code: overloaded',
  "API Error: Request rejected (429) · You've hit your 5-hour limit? No, this request was overloaded.",
  `API Error: Request rejected (429) · A: B: C: D: ${FIVE_HOUR_LINE} (HTTP 429, rate_limit_error)`,
  "API Error: Request rejected (429) · A: B: C: You've hit your gateway: Claude AI usage limit reached|1768483800 (HTTP 429, rate_limit_error)"
])(
  'rejects throttles, bad labels, unknown hints, gateway-only text, non-429 trailers, prose, and >3 labels (%s)',
  (text) => {
    expect(new ClaudeUsageLimits().assistant(limitAssistant(text), JAN)).toBeNull()
    expect(
      new ClaudeUsageLimits().result({ ...pooledResult, result: text }, JAN, true, null)
    ).toBeNull()
  }
)

it('reads a wrapped limit line followed by an allowance note, gateway telemetry, and trailing period', () => {
  const now = Date.parse('2026-12-25T09:29:00.000Z')
  const prefix = 'API Error: Request rejected (429) · Example Gateway: Claude Code: '
  const weekly = "You've hit your weekly limit · resets Dec 26, 4pm (America/Los_Angeles)"
  const fiveHour = "You've hit your 5-hour limit · resets 11:50pm (America/Los_Angeles)"
  const note = ' (out of its allowance: not asked again before Dec 26 16:00 UTC-8)'
  const trailer = ' (HTTP 429, rate_limit_error)'
  const weeklyReset = Date.parse('2026-12-27T00:00:00.000Z')
  const weeklyLimit = {
    window: 'weekly',
    resetsAt: weeklyReset,
    blockers: [{ provider: 'claude', scope: '7d', resetsAt: weeklyReset }]
  }

  for (const text of [
    `${prefix}${weekly}${note}\ngateway: (reset after 30h31m28s)${trailer}.`,
    `${prefix}${weekly}\ngateway: (reset after 34h33m55s)${trailer}`,
    `${prefix}${weekly}${note}${trailer}`
  ]) {
    const resultRow = new ClaudeUsageLimits().result(
      { ...pooledResult, result: text },
      now,
      true,
      null
    )
    expect(readAgentSessionFailureFact(resultRow?.failure)).toMatchObject({
      kind: 'usageLimitReached',
      usageLimit: weeklyLimit
    })
    const assistantRow = new ClaudeUsageLimits().assistant(limitAssistant(text), now)
    expect(readAgentSessionFailureFact(assistantRow?.failure)).toMatchObject({
      kind: 'usageLimitReached',
      usageLimit: weeklyLimit
    })
  }

  const fiveHourReset = Date.parse('2026-12-26T07:50:00.000Z')
  const crlfText = `${prefix}${fiveHour}\r\ngateway: (reset after 14m47s)${trailer}`
  const crlfRow = new ClaudeUsageLimits().result(
    { ...pooledResult, result: crlfText },
    now,
    true,
    null
  )
  expect(readAgentSessionFailureFact(crlfRow?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: {
      window: 'session',
      resetsAt: fiveHourReset,
      blockers: [{ provider: 'claude', scope: '5h', resetsAt: fiveHourReset }]
    }
  })
})

// The assistant frame a subscription limit ends a turn with when the CLI sends no typed api_error.
const limitAssistant = (text: string) => ({
  type: 'assistant',
  error: 'rate_limit',
  parent_tool_use_id: null,
  message: { content: [{ type: 'text', text }] }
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

it('reads an API-key 5-hour usage quota and its absolute reset behind the CLI 429 wrapper', () => {
  const now = Date.parse('2027-01-02T09:00:00.000Z')
  const reset = Date.parse('2027-01-15T10:37:34.000Z')
  const quota =
    'You have exceeded the 5-hour usage quota. It will reset at 2027-01-15 18:37:34 +0800 CST.'
  const wrapped = `API Error: Request rejected (429) · ${quota}`
  const withAdvice = `${wrapped} We recommend upgrading your plan for more quota, or waiting for the reset.`
  const expected = {
    window: 'session',
    resetsAt: reset,
    blockers: [{ provider: 'claude', scope: '5h', resetsAt: reset }]
  }

  for (const text of [quota, wrapped, withAdvice]) {
    const resultRow = new ClaudeUsageLimits().result(
      { ...pooledResult, result: text },
      now,
      true,
      null
    )
    expect(readAgentSessionFailureFact(resultRow?.failure)).toMatchObject({
      kind: 'usageLimitReached',
      usageLimit: expected
    })
    const assistantRow = new ClaudeUsageLimits().assistant(limitAssistant(text), now)
    expect(readAgentSessionFailureFact(assistantRow?.failure)).toMatchObject({
      kind: 'usageLimitReached',
      usageLimit: expected
    })
  }
})
