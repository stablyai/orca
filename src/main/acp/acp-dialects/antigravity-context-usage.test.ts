import { describe, expect, it } from 'vitest'
import { isAdmissibleAgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage-schema'
import { sameAgentSessionContextUsageFacts } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { selectStructuredAgentContextUsage } from '../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { ANTIGRAVITY_ACP_DIALECT, ANTIGRAVITY_AGY_ORCA_HOME_DIALECT } from './antigravity-dialect'

const SESSION = 'session-1'

function usageFrame(used: number, size: number, meta?: Record<string, unknown>) {
  return {
    sessionId: SESSION,
    update: {
      sessionUpdate: 'usage_update',
      used,
      size,
      ...(meta ? { _meta: meta } : {})
    }
  }
}

describe('Antigravity ACP context usage auto-compact threshold', () => {
  it('derives autoCompactAtTokens from AGY_CLI_AUTO_COMPACT_OVERRIDE on live and replayed usage_update frames', () => {
    for (const dialect of [ANTIGRAVITY_ACP_DIALECT, ANTIGRAVITY_AGY_ORCA_HOME_DIALECT]) {
      const translator = new AcpTimelineTranslator({
        sessionId: SESSION,
        dialect,
        launchEnv: { AGY_CLI_AUTO_COMPACT_OVERRIDE: '500K' }
      })
      translator.beginLoad()
      expect(translator.notification('session/update', usageFrame(372_718, 1_048_576), 10)).toEqual(
        []
      )
      const replayed = translator.finishLoad()
      expect(replayed).toEqual([
        {
          type: 'context.usage',
          usage: {
            window: { tokens: 1_048_576, capturedAt: 10 },
            used: {
              kind: 'estimate',
              capturedAt: 10,
              autoCompactAtTokens: 500_000,
              usage: {
                inputTokens: 372_718,
                cacheReadInputTokens: 0,
                cacheCreationInputTokens: 0,
                outputTokens: 0
              }
            }
          },
          join: { thread: SESSION }
        }
      ])
      const event = replayed[0]
      if (event.type !== 'context.usage') {
        throw new Error('expected context.usage event')
      }
      expect(isAdmissibleAgentSessionContextUsage(event.usage)).toBe(true)
      expect(selectStructuredAgentContextUsage([], event.usage)).toEqual({
        usedTokens: 372_718,
        windowTokens: 1_048_576,
        percentage: 36,
        autoCompactAtTokens: 500_000,
        estimated: true,
        categories: []
      })
    }
  })

  it('prefers an agent-reported threshold in usage_update._meta over the launch environment override', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      launchEnv: { AGY_CLI_AUTO_COMPACT_OVERRIDE: '500K' }
    })
    translator.openPrompt('prompt-1', 1)
    const events = translator.notification(
      'session/update',
      usageFrame(300_000, 1_048_576, { autoCompactThreshold: 400_000 }),
      2
    )
    const usageEvent = events.find((event) => event.type === 'context.usage')
    expect(usageEvent).toEqual({
      type: 'context.usage',
      usage: {
        window: { tokens: 1_048_576, capturedAt: 2 },
        used: {
          kind: 'estimate',
          capturedAt: 2,
          autoCompactAtTokens: 400_000,
          usage: {
            inputTokens: 300_000,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            outputTokens: 0
          }
        }
      },
      join: { thread: SESSION, turn: 'prompt:prompt-1' }
    })

    // Reported threshold at or above the window (or explicitly disabled) must not fall back to env.
    const atWindow = translator.notification(
      'session/update',
      usageFrame(310_000, 1_048_576, { autoCompactAtTokens: 1_048_576 }),
      3
    )
    expect(atWindow.find((event) => event.type === 'context.usage')).toEqual({
      type: 'context.usage',
      usage: {
        window: { tokens: 1_048_576, capturedAt: 3 },
        used: {
          kind: 'estimate',
          capturedAt: 3,
          usage: {
            inputTokens: 310_000,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            outputTokens: 0
          }
        }
      },
      join: { thread: SESSION, turn: 'prompt:prompt-1' }
    })

    const disabled = translator.notification(
      'session/update',
      usageFrame(320_000, 1_048_576, { autoCompact: { enabled: false } }),
      4
    )
    expect(disabled.find((event) => event.type === 'context.usage')).toEqual({
      type: 'context.usage',
      usage: {
        window: { tokens: 1_048_576, capturedAt: 4 },
        used: {
          kind: 'estimate',
          capturedAt: 4,
          usage: {
            inputTokens: 320_000,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            outputTokens: 0
          }
        }
      },
      join: { thread: SESSION, turn: 'prompt:prompt-1' }
    })
  })

  it('omits autoCompactAtTokens when unset or not below the model window and detects threshold changes', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      launchEnv: { AGY_CLI_AUTO_COMPACT_OVERRIDE: '2M' }
    })
    translator.openPrompt('prompt-1', 1)
    const aboveWindow = translator.notification('session/update', usageFrame(200_000, 1_048_576), 2)
    const first = aboveWindow.find((event) => event.type === 'context.usage')
    expect(first?.type === 'context.usage' ? first.usage.used : undefined).toEqual({
      kind: 'estimate',
      capturedAt: 2,
      usage: {
        inputTokens: 200_000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        outputTokens: 0
      }
    })

    const next = translator.notification(
      'session/update',
      usageFrame(200_000, 1_048_576, { autoCompactAtTokens: 512_000 }),
      3
    )
    const second = next.find((event) => event.type === 'context.usage')
    expect(second?.type === 'context.usage' ? second.usage.used : undefined).toEqual({
      kind: 'estimate',
      capturedAt: 3,
      autoCompactAtTokens: 512_000,
      usage: {
        inputTokens: 200_000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        outputTokens: 0
      }
    })
    if (first?.type === 'context.usage' && second?.type === 'context.usage') {
      expect(sameAgentSessionContextUsageFacts(first.usage, second.usage)).toBe(false)
    }
  })
})
