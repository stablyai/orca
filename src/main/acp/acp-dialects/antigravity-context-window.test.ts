import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from './antigravity-dialect'
import {
  ANTIGRAVITY_GEMINI_EFFECTIVE_CONTEXT_WINDOW,
  isAntigravityGeminiModel,
  normalizeAntigravityContextWindow
} from './antigravity-context-window'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'

describe('antigravity context window normalization', () => {
  it('normalizes raw 1M usage_update windows to 500K for Gemini models and leaves non-Gemini or smaller windows untouched', () => {
    for (const model of [
      'gemini-4-neon',
      'gemini-4-neon-high',
      'gemini-4-carbon-medium',
      'gemini-4-hydrogen-low',
      'gemini-pro-orchestrator-neon',
      'gemini-3.1-pro'
    ]) {
      expect(isAntigravityGeminiModel(model)).toBe(true)
      expect(normalizeAntigravityContextWindow(1_048_576, model)).toBe(
        ANTIGRAVITY_GEMINI_EFFECTIVE_CONTEXT_WINDOW
      )
      expect(normalizeAntigravityContextWindow(1_000_000, model)).toBe(
        ANTIGRAVITY_GEMINI_EFFECTIVE_CONTEXT_WINDOW
      )
      // Smaller agent-reported windows (e.g. 256K, 512K, 900K) are preserved as-is.
      expect(normalizeAntigravityContextWindow(512_000, model)).toBe(512_000)
      expect(normalizeAntigravityContextWindow(256_000, model)).toBe(256_000)
    }

    for (const model of [
      'claude-opus-5-5-high',
      'claude-sonnet-5-5-medium',
      'gpt-5.4',
      undefined
    ]) {
      expect(isAntigravityGeminiModel(model)).toBe(false)
      expect(normalizeAntigravityContextWindow(1_048_576, model)).toBe(1_048_576)
      expect(normalizeAntigravityContextWindow(1_000_000, model)).toBe(1_000_000)
    }
  })

  it('applies normalization across live turns, mid-session model switches, and session/load replay', () => {
    let activeModel: string | undefined
    const translator = new AcpTimelineTranslator({
      sessionId: 'sess-agy-1',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      currentModel: () => activeModel
    })

    // During session/load replay, the model is not adopted until after replayed frames arrive.
    translator.beginLoad()
    expect(
      translator.notification(
        'session/update',
        {
          sessionId: 'sess-agy-1',
          update: { sessionUpdate: 'usage_update', used: 250_000, size: 1_048_576 }
        },
        100
      )
    ).toEqual([])
    activeModel = 'gemini-4-neon'
    const replayed = translator.finishLoad()
    expect(replayed).toHaveLength(1)
    expect(replayed[0]).toMatchObject({
      type: 'context.usage',
      usage: { window: { tokens: 500_000 } }
    })

    // Switching to Claude preserves the 1M window on the next usage_update.
    activeModel = 'claude-opus-5-5-high'
    const claudeEvents = translator.notification(
      'session/update',
      {
        sessionId: 'sess-agy-1',
        update: { sessionUpdate: 'usage_update', used: 260_000, size: 1_000_000 }
      },
      200
    )
    expect(claudeEvents).toMatchObject([
      {
        type: 'context.usage',
        usage: { window: { tokens: 1_000_000 } }
      }
    ])

    // Switching back to Gemini Carbon normalizes 1M back to 500K.
    activeModel = 'gemini-4-carbon'
    const carbonEvents = translator.notification(
      'session/update',
      {
        sessionId: 'sess-agy-1',
        update: { sessionUpdate: 'usage_update', used: 270_000, size: 1_048_576 }
      },
      300
    )
    expect(carbonEvents).toMatchObject([
      {
        type: 'context.usage',
        usage: { window: { tokens: 500_000 } }
      }
    ])
  })
})
