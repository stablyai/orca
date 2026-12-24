import { describe, expect, it } from 'vitest'
import {
  antigravityRetryDelayFromServerLog,
  parseAntigravityTranscriptRetryBatch
} from './antigravity-turn-retry-parser'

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
  it('classifies retries without leaking private Go details and clears superseded steps', () => {
    const sameSecondMs = Date.parse('2026-12-08T18:51:11.650Z')
    const secretErr =
      'API error (attempt 2): Post "https://example.test/?key=secret": read tcp 192.168.0.18:51372->172.217.119.4:443: connection reset by peer'
    const cases = [
      [
        secretErr,
        { connectionError: true, reason: 'connection_closed', rawMessage: 'Connection closed' }
      ],
      [
        'API error (attempt 3): stream idle timeout (5m0s)',
        { connectionError: true, reason: 'stream_idle_timeout', rawMessage: 'Stream idle timeout' }
      ],
      ['API error (attempt 1): transport error (HTTP 503): No capacity', { status: 503 }]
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
        errLine(9, 'API error (attempt 1): INVALID_ARGUMENT (code 400)')
      ]).retry
    ).toBeNull()

    const modelDone = JSON.stringify({
      step_index: 58,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE'
    })
    const superseded = parseAntigravityTranscriptRetryBatch(
      [errLine(57, 'API error (attempt 1): stream reading error: unexpected EOF'), modelDone],
      { minCreatedAtMs: sameSecondMs, trackClear: false }
    )
    expect(superseded).toEqual({ retry: null, cleared: true, lastStepIndex: 58 })
  })
})

describe('antigravityRetryDelayFromServerLog', () => {
  it('matches year-boundary timestamps and ignores incomplete or mismatched lines', () => {
    const detail = 'stream reading error: unexpected EOF'
    const janAt = new Date(2027, 0, 1, 0, 0, 1, 0).getTime()
    const dec = `I1231 23:59:59.500000 122 machine_generate.go:599] Run: attempt 1 failed (${detail}), retrying in 4s`
    const jan = `I0101 00:00:01.250000 122 machine_generate.go:599] Run: attempt 2 failed (${detail}), retrying in 1m2.5s`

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
    ).toEqual({
      observedAt: new Date(2027, 0, 1, 0, 0, 1, 250).getTime(),
      delayMs: 62_500
    })
    expect(
      antigravityRetryDelayFromServerLog(`${dec}\n`, {
        attempt: 1,
        rawDetail: detail,
        createdAtMs: janAt
      })
    ).toEqual({
      observedAt: new Date(2026, 11, 31, 23, 59, 59, 500).getTime(),
      delayMs: 4_000
    })
    expect(
      antigravityRetryDelayFromServerLog(`${jan}\n`, {
        attempt: 2,
        rawDetail: 'connection reset by peer',
        createdAtMs: janAt
      })
    ).toBeUndefined()
  })
})
