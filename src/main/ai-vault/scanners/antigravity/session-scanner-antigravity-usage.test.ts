import { describe, expect, it } from 'vitest'
import { createAntigravitySessionResumeState } from './session-scanner-antigravity-parser'

describe('Antigravity transcript usage', () => {
  it('counts metered model steps once across a resumed parser fold', async () => {
    const state = createAntigravitySessionResumeState({
      path: '/home/test/brain/s1/.system_generated/logs/transcript.jsonl',
      mtimeMs: 1,
      modifiedAt: '2026-12-09T11:00:00.000Z'
    })
    state.consumeLine(
      JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: 'Sample prompt'
      })
    )
    state.consumeLine(
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: 'Sample answer',
        input_tokens: 30,
        output_tokens: 10,
        cache_read_tokens: 90
      })
    )
    const resumed = state.clone()
    resumed.consumeLine(
      JSON.stringify({
        source: 'SYSTEM',
        type: 'CHECKPOINT',
        input_tokens: 30,
        output_tokens: 10,
        cache_read_tokens: 90
      })
    )
    resumed.consumeLine(
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: 'Unmetered response',
        input_tokens: 20,
        output_tokens: 5
      })
    )
    resumed.consumeLine(
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: 'Another reply',
        input_tokens: 40,
        output_tokens: 5,
        cache_read_tokens: 0
      })
    )

    expect(await resumed.finalize('linux')).toMatchObject({
      totalTokens: 175,
      antigravityTokenUsage: {
        inputTokens: 70,
        outputTokens: 15,
        cacheReadTokens: 90,
        modelSteps: 2
      }
    })
    expect(await state.finalize('linux')).toMatchObject({ totalTokens: 130 })
  })
})
