import { describe, expect, it } from 'vitest'
import { parseQwenTokenUsageLine, qwenOutputIncludesThoughts } from './qwen-token-usage-parser'

const emptyCwd = new Map<string, string | null>()

const baseRecord = {
  schemaVersion: 1,
  sessionId: 'sess-a',
  timestamp: '2025-06-01T12:00:00.000Z',
  model: 'qwen3-coder',
  inputTokens: 100,
  outputTokens: 40,
  cachedTokens: 120,
  thoughtsTokens: 50
}

describe('parseQwenTokenUsageLine', () => {
  it('maps Gemini-style auth with thoughts counted outside output', () => {
    const event = parseQwenTokenUsageLine(
      JSON.stringify({ ...baseRecord, id: 'call-gemini', authType: 'gemini-api-key' }),
      emptyCwd
    )
    expect(event).toMatchObject({
      inputTokens: 100,
      cachedInputTokens: 100,
      outputTokens: 90,
      reasoningOutputTokens: 50,
      totalTokens: 190,
      hasStableEventId: true
    })
  })

  it('keeps thoughts inside output for openai-style auth types', () => {
    const event = parseQwenTokenUsageLine(
      JSON.stringify({ ...baseRecord, id: 'call-openai', authType: 'openai' }),
      emptyCwd
    )
    expect(event).toMatchObject({
      outputTokens: 40,
      reasoningOutputTokens: 40,
      totalTokens: 140,
      hasStableEventId: true
    })
    expect(qwenOutputIncludesThoughts('qwen-oauth')).toBe(true)
    expect(qwenOutputIncludesThoughts('gemini-api-key')).toBe(false)
  })

  it('accepts totalTokens-only rows from providers that omit components', () => {
    const event = parseQwenTokenUsageLine(
      JSON.stringify({
        schemaVersion: 1,
        id: 'total-only',
        sessionId: 'sess-total',
        timestamp: '2025-06-02T00:00:00.000Z',
        totalTokens: 512
      }),
      emptyCwd
    )
    expect(event).toMatchObject({
      sessionId: 'sess-total',
      totalTokens: 512,
      inputTokens: 0,
      outputTokens: 0
    })
  })

  it('keeps a YYYY-MM-DD localDate and ignores a malformed one', () => {
    const dated = parseQwenTokenUsageLine(
      JSON.stringify({
        id: 'call-local',
        sessionId: 'sess-local',
        timestamp: '2025-06-15T12:00:00.000Z',
        localDate: '2025-06-14',
        inputTokens: 4,
        outputTokens: 1
      }),
      emptyCwd
    )
    expect(dated?.localDay).toBe('2025-06-14')
    const malformed = parseQwenTokenUsageLine(
      JSON.stringify({
        id: 'call-bad-day',
        sessionId: 'sess-local',
        timestamp: '2025-06-15T12:00:00.000Z',
        localDate: 'June 14',
        inputTokens: 4,
        outputTokens: 1
      }),
      emptyCwd
    )
    expect(malformed?.localDay).toBeNull()
  })

  it('inherits workspace from the session cwd index when the row omits cwd', () => {
    const cwdBySession = new Map<string, string | null>([['sess-b', '/repo/wt']])
    const line = JSON.stringify({
      id: 'exec-9',
      sessionId: 'sess-b',
      timestamp: '2025-06-01T12:00:00.000Z',
      inputTokens: 10,
      outputTokens: 5,
      cachedTokens: 2,
      thoughtsTokens: 1,
      authType: 'openai'
    })
    const event = parseQwenTokenUsageLine(line, cwdBySession)
    expect(event?.eventKey).toBe('id:exec-9')
    expect(event?.cwd).toBe('/repo/wt')
    expect(event?.totalTokens).toBe(15)
  })

  it('keeps distinct idless totalTokens-only rows from colliding on the fallback key', () => {
    const shared = {
      schemaVersion: 1,
      sessionId: 'sess-total-only',
      timestamp: '2025-06-02T00:00:00.000Z'
    }
    const first = parseQwenTokenUsageLine(JSON.stringify({ ...shared, totalTokens: 512 }), emptyCwd)
    const second = parseQwenTokenUsageLine(
      JSON.stringify({ ...shared, totalTokens: 1024 }),
      emptyCwd
    )
    expect(first?.hasStableEventId).toBe(false)
    expect(second?.hasStableEventId).toBe(false)
    expect(first?.eventKey).not.toBe(second?.eventKey)
  })

  it('reuses the same fallback key when totalTokens-only rows match', () => {
    const line = JSON.stringify({
      schemaVersion: 1,
      sessionId: 'sess-copy',
      timestamp: '2025-06-02T00:00:00.000Z',
      totalTokens: 256
    })
    const left = parseQwenTokenUsageLine(line, emptyCwd)
    const right = parseQwenTokenUsageLine(line, emptyCwd)
    expect(left?.eventKey).toBe(right?.eventKey)
  })

  it('skips rows with zero tokens', () => {
    const line = JSON.stringify({
      id: 'empty',
      sessionId: 'sess-z',
      timestamp: '2025-01-01T00:00:00.000Z',
      inputTokens: 0,
      outputTokens: 0
    })
    expect(parseQwenTokenUsageLine(line, emptyCwd)).toBeNull()
  })
})
