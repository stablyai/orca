import { expect, it } from 'vitest'
import { contextTokensFromUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { ZcodeSubagentTracker } from './zcode-subagents'
import { ZcodeTimelineTranslator } from './zcode-timeline-translator'

it.each([
  { cacheWrite: 0, uncached: 3153 },
  { cacheWrite: 100, uncached: 3053 }
])(
  'counts cached input once across ZCode live and snapshot events ($cacheWrite written)',
  ({ cacheWrite, uncached }) => {
    const translator = new ZcodeTimelineTranslator(
      'session',
      new ZcodeSubagentTracker('session', () => {})
    )
    const cache = { inputTokens: 332433, cacheReadTokens: 329280, cacheWriteTokens: cacheWrite }
    const snapshot = translator.contextUsageFromSnapshot(
      { runtime: { contextUsage: { size: 400000, used: 332433, cache } } },
      1
    )
    const live = translator.sessionEvent(
      'session.updated',
      {
        contextWindow: 400000,
        usage: { input: 332433, cacheRead: 329280, cacheWrite, output: 17 }
      },
      2
    )
    for (const [event] of [snapshot, live.events]) {
      if (event?.type !== 'context.usage' || event.usage.used?.kind !== 'estimate') {
        throw new Error('Expected a ZCode context estimate')
      }
      const { usage } = event.usage.used
      expect(contextTokensFromUsage(usage)).toBe(332433)
      expect(usage).toMatchObject({
        inputTokens: uncached,
        cacheReadInputTokens: 329280,
        cacheCreationInputTokens: cacheWrite
      })
    }
  }
)
