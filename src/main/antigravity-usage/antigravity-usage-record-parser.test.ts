import { describe, expect, it } from 'vitest'
import { parseAntigravityUsageLine } from './antigravity-usage-record-parser'

describe('parseAntigravityUsageLine', () => {
  it.each(['DONE', 'CANCELED', 'ERROR'] as const)(
    'parses PLANNER_RESPONSE with status %s and uncached input_tokens',
    (status) => {
      const line = JSON.stringify({
        step_index: 4,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status,
        created_at: '2026-12-31T02:46:59Z',
        model: 'gemini-4-hydrogen-medium',
        input_tokens: 3181,
        cache_read_tokens: 23925,
        output_tokens: 246
      })

      expect(parseAntigravityUsageLine(line, 'conv-1', '/repo/worktree')).toEqual({
        sessionId: 'conv-1',
        timestamp: '2026-12-31T02:46:59Z',
        eventKey: 'conv-1:4',
        model: 'gemini-4-hydrogen-medium',
        cwd: '/repo/worktree',
        inputTokens: 3181,
        cachedInputTokens: 23925,
        outputTokens: 246,
        reasoningOutputTokens: 0,
        totalTokens: 3181 + 23925 + 246
      })
    }
  )

  it('ignores non-PLANNER_RESPONSE lines and malformed JSON', () => {
    expect(
      parseAntigravityUsageLine(
        JSON.stringify({
          type: 'USER_INPUT',
          step_index: 0,
          created_at: '2026-12-31T02:46:59Z'
        }),
        'conv-1',
        null
      )
    ).toBeNull()
    expect(parseAntigravityUsageLine('{"type":"PLANNER_RESPONSE",', 'conv-1', null)).toBeNull()
    expect(parseAntigravityUsageLine('', 'conv-1', null)).toBeNull()
  })

  it('handles null model and missing token fields without dropping non-zero records', () => {
    const line = JSON.stringify({
      step_index: 0,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-31T02:46:59Z',
      model: null,
      output_tokens: 42
    })

    expect(parseAntigravityUsageLine(line, 'conv-2', null)).toEqual({
      sessionId: 'conv-2',
      timestamp: '2026-12-31T02:46:59Z',
      eventKey: 'conv-2:0',
      model: null,
      cwd: null,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 42,
      reasoningOutputTokens: 0,
      totalTokens: 42
    })
  })

  it('skips records when all token fields are zero or missing', () => {
    const line = JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-31T02:46:59Z',
      input_tokens: 0,
      cache_read_tokens: 0,
      output_tokens: 0
    })

    expect(parseAntigravityUsageLine(line, 'conv-3', null)).toBeNull()
  })
})
