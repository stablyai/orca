import { describe, expect, it } from 'vitest'
import { parseAntigravityRetryLogLine, parseGoDurationMs } from './antigravity-retry-log-parser'

describe('parseGoDurationMs', () => {
  it('parses simple and compound Go durations and rejects invalid inputs', () => {
    expect(parseGoDurationMs('4s')).toBe(4_000)
    expect(parseGoDurationMs('5.868223247s')).toBe(5_868)
    expect(parseGoDurationMs('1m0.72234527s')).toBe(60_722)
    expect(parseGoDurationMs('500ms')).toBe(500)
    expect(parseGoDurationMs('1h2m3s')).toBe(3_723_000)
    expect(parseGoDurationMs('0s')).toBeUndefined()
    expect(parseGoDurationMs('')).toBeUndefined()
    expect(parseGoDurationMs('not-a-duration')).toBeUndefined()
  })
})

describe('parseAntigravityRetryLogLine', () => {
  it('extracts attempt, status, error, delayMs, and concise message from 503 capacity retries', () => {
    const line =
      'I1209 15:52:59.261372     568 run.go:308] Run: attempt 2 failed (transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-neon-medium on the server: UNAVAILABLE (code 503): No capacity available for model gemini-4-neon-medium on the server), retrying in 1m0.72234527s'

    expect(parseAntigravityRetryLogLine(line)).toEqual({
      attempt: 2,
      delayMs: 60_722,
      status: 503,
      error: 'UNAVAILABLE',
      rawMessage: 'HTTP 503: No capacity available for model gemini-4-neon-medium on the server'
    })
  })

  it('extracts 429 rate-limit retry lines and ignores non-retry glog lines', () => {
    const rateLimitLine =
      'I1209 15:50:58.686486     568 run.go:308] Run: attempt 1 failed (transport error (ResourceExhausted, HTTP 429): Rate limit exceeded), retrying in 12s'
    expect(parseAntigravityRetryLogLine(rateLimitLine)).toEqual({
      attempt: 1,
      delayMs: 12_000,
      status: 429,
      rawMessage: 'HTTP 429: Rate limit exceeded'
    })

    expect(
      parseAntigravityRetryLogLine(
        'I1209 15:51:15.848837     568 http_helpers.go:816] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse'
      )
    ).toBeNull()
    expect(
      parseAntigravityRetryLogLine(
        'E1208 22:26:09.493497     488 errorreport.go:282] agent executor error: UNAVAILABLE (code 503)'
      )
    ).toBeNull()
  })
})
