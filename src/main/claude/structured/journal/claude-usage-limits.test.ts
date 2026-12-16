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

it('reads the pooled 429 even after an assistant error typed it as another cause', () => {
  const row = new ClaudeUsageLimits().result(pooledResult, NOW, true, { cause: 'other' })
  expect(readAgentSessionFailureFact(row?.failure)?.kind).toBe('usageLimitReached')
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

it("reads the CLI's own limit line as a usage limit, with a rejection's reset", () => {
  const limits = new ClaudeUsageLimits()
  limits.observe(
    {
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: NOW / 1000 + 3600
      }
    },
    NOW
  )
  const row = limits.assistant(
    limitAssistant('You’ve hit your session limit · resets 1am (America/New_York)'),
    NOW
  )
  expect(readAgentSessionFailureFact(row?.failure)).toMatchObject({
    kind: 'usageLimitReached',
    usageLimit: { window: 'session', resetsAt: NOW + 3600 * 1000 }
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
