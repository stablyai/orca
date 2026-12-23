import { expect, it } from 'vitest'
import { antigravityRetryFromLog } from './antigravity-turn-retries'

it('reads only fresh, complete agy retries and keeps private diagnostics out of the activity', () => {
  const since = new Date(2026, 11, 10, 8, 30, 0).getTime()
  const timeout =
    'I1210 08:30:01.123456    122 machine_generate.go:599] Run: attempt 2 failed (stream reading error: stream idle timeout (5m0s): context deadline exceeded), retrying in 6.226s'
  const drop =
    'I1210 08:30:10.000000    122 machine_generate.go:599] Run: attempt 3 failed (request failed: Post "https://example.test/?key=secret": write tcp 127.0.0.1:1234: write: broken pipe), retrying in 1m2.5s'
  const partial = `${timeout}\r\n${drop}`
  const first = antigravityRetryFromLog(partial, since)
  expect(first?.activity.retry).toEqual({
    kind: 'connection_error',
    rawMessage: 'Stream idle timeout',
    attempt: 2,
    retryAt: since + 7349
  })
  expect(antigravityRetryFromLog(partial, since + 1123)).toBeUndefined()
  const next = antigravityRetryFromLog(`${partial}\n`, since + 1123)
  expect(next?.activity.retry).toEqual({
    kind: 'connection_error',
    rawMessage: 'Connection closed',
    attempt: 3,
    retryAt: since + 72500
  })
  expect(JSON.stringify(next)).not.toContain('secret')
  expect(antigravityRetryFromLog(`${drop}\n`, since + 11000)).toBeUndefined()
  expect(antigravityRetryFromLog(`assistant: ${drop}\n`, since)).toBeUndefined()
})
