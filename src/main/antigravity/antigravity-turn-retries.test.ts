import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  antigravityRetryDelayFromServerLog,
  parseAntigravityTranscriptRetryBatch
} from './antigravity-turn-retry-parser'

afterEach(() => {
  vi.restoreAllMocks()
})

const errLine = (step: number, error: string, createdAt = '2026-12-08T18:51:11Z') =>
  JSON.stringify({
    step_index: step,
    source: 'SYSTEM',
    type: 'ERROR_MESSAGE',
    status: 'DONE',
    error,
    created_at: createdAt
  })

describe('parseAntigravityTranscriptRetryBatch', () => {
  it('classifies agy stream, timeout, and HTTP retries without leaking private Go details', () => {
    const sameSecondMs = Date.parse('2026-12-08T18:51:11.650Z')
    const cases = [
      [
        'API error (attempt 1): stream reading error: unexpected EOF',
        { connectionError: true, reason: 'connection_closed', rawMessage: 'Connection closed' }
      ],
      [
        'API error (attempt 2): request failed: Post "https://example.test/?key=secret": read tcp 192.168.0.18:51372->172.217.119.4:443: read: connection reset by peer',
        { connectionError: true, reason: 'connection_closed', rawMessage: 'Connection closed' }
      ],
      [
        'API error (attempt 3): stream reading error: stream idle timeout (5m0s): context deadline exceeded',
        { connectionError: true, reason: 'stream_idle_timeout', rawMessage: 'Stream idle timeout' }
      ],
      [
        'API error (attempt 1): transport error (Unavailable, HTTP 503): No capacity available',
        { status: 503 }
      ],
      [
        'API error (attempt 2): transport error (ResourceExhausted, HTTP 429): quota',
        { status: 429 }
      ]
    ] as const

    for (const [index, [error, expected]] of cases.entries()) {
      const parsed = parseAntigravityTranscriptRetryBatch([errLine(index + 1, error)], {
        minCreatedAtMs: sameSecondMs
      })
      expect(parsed.retry?.classification).toEqual(expected)
      expect(JSON.stringify(parsed.retry?.classification)).not.toMatch(/secret|192\.168\.0\.18/)
    }

    expect(
      parseAntigravityTranscriptRetryBatch([
        errLine(9, 'API error (attempt 1): INVALID_ARGUMENT (code 400): bad request')
      ]).retry
    ).toBeNull()
  })

  it('skips JSON.parse on non-retry lines when trackClear is false, and clears superseded retries', () => {
    const parseSpy = vi.spyOn(JSON, 'parse')
    const normalLines = Array.from({ length: 50 }, (_, i) =>
      JSON.stringify({ step_index: i, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE' })
    )
    const idle = parseAntigravityTranscriptRetryBatch(normalLines, { trackClear: false })
    expect(idle.retry).toBeNull()
    expect(parseSpy).not.toHaveBeenCalled()

    const superseded = parseAntigravityTranscriptRetryBatch(
      [
        errLine(
          57,
          'API error (attempt 1): stream reading error: unexpected EOF',
          '2026-12-07T17:20:31Z'
        ),
        JSON.stringify({
          step_index: 58,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE'
        })
      ],
      { minCreatedAtMs: Date.parse('2026-12-07T17:20:00Z'), trackClear: false }
    )
    expect(superseded.retry).toBeNull()
    expect(superseded.cleared).toBe(true)
    expect(superseded.lastStepIndex).toBe(58)

    expect(
      parseAntigravityTranscriptRetryBatch(
        [
          errLine(
            57,
            'API error (attempt 1): stream reading error: unexpected EOF',
            '2026-12-07T17:20:31Z'
          )
        ],
        { lastStepIndex: 58 }
      ).retry
    ).toBeNull()
  })
})

describe('antigravityRetryDelayFromServerLog', () => {
  it('matches exact attempt, detail, and year-boundary timestamp while ignoring incomplete lines', () => {
    const detail = 'stream reading error: unexpected EOF'
    const janAt = new Date(2027, 0, 1, 0, 0, 1, 0).getTime()
    const dec =
      'I1231 23:59:59.500000    122 machine_generate.go:599] Run: attempt 1 failed (stream reading error: unexpected EOF), retrying in 4s'
    const jan =
      'I0101 00:00:01.250000    122 machine_generate.go:599] Run: attempt 2 failed (stream reading error: unexpected EOF), retrying in 1m2.5s'

    expect(
      antigravityRetryDelayFromServerLog(`${dec}\n${jan}`, {
        attempt: 2,
        rawDetail: detail,
        createdAtMs: janAt
      })
    ).toBeUndefined()
    expect(
      antigravityRetryDelayFromServerLog(`${dec}\n${jan}\n`, {
        attempt: 2,
        rawDetail: detail,
        createdAtMs: janAt
      })
    ).toEqual({ observedAt: new Date(2027, 0, 1, 0, 0, 1, 250).getTime(), delayMs: 62_500 })
    expect(
      antigravityRetryDelayFromServerLog(`${dec}\n`, {
        attempt: 1,
        rawDetail: detail,
        createdAtMs: janAt
      })
    ).toEqual({ observedAt: new Date(2026, 11, 31, 23, 59, 59, 500).getTime(), delayMs: 4_000 })
    expect(
      antigravityRetryDelayFromServerLog(`${jan}\n`, {
        attempt: 2,
        rawDetail: 'stream reading error: connection reset by peer',
        createdAtMs: janAt
      })
    ).toBeUndefined()
  })
})
