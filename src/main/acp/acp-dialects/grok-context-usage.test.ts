import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { GROK_ACP_DIALECT } from './grok-dialect'

const SESSION = 'session-1'
const lane = () => new AcpTimelineTranslator({ sessionId: SESSION, dialect: GROK_ACP_DIALECT })

/** Replays a captured single-prompt exchange through a fresh lane. */
function replay(name: string): ProviderTimelineEvent[] {
  const grok = lane()
  return readFileSync(join(import.meta.dirname, '../fixtures', name), 'utf8')
    .trim()
    .split('\n')
    .flatMap((line, at) => {
      const { message } = JSON.parse(line)
      if (message.method === 'session/prompt') {
        return grok.openPrompt('prompt-1', at).events
      }
      if (message.method) {
        return grok.notification(message.method, message.params, at)
      }
      return message.result ? grok.promptResult('prompt-1', message.result, at) : []
    })
}

function usedTokens(events: ProviderTimelineEvent[]): number[] {
  return events.flatMap((event) =>
    event.type === 'context.usage' && event.usage.used?.kind === 'estimate'
      ? [event.usage.used.usage.inputTokens + event.usage.used.usage.cacheReadInputTokens]
      : []
  )
}

describe('Grok context usage', () => {
  it('reads the live context count, not billing summed over server-side searches', () => {
    const grok = lane()
    const { promptId } = grok.openPrompt('prompt-1', 1)
    const reply = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } }
    const billing = {
      sessionUpdate: 'response_completed',
      usage: { input_tokens: 30898, output_tokens: 12, cache_read_input_tokens: 289280 }
    }
    const events = [
      // The response streams first, stamped with the count from before it.
      ...grok.notification(
        'session/update',
        { sessionId: SESSION, update: reply, _meta: { promptId, totalTokens: 1445 } },
        2
      ),
      ...grok.notification(
        '_x.ai/session_notification',
        { sessionId: SESSION, update: billing },
        2
      ),
      ...grok.notification(
        'session/update',
        { sessionId: SESSION, update: reply, _meta: { promptId, totalTokens: 103795 } },
        3
      ),
      ...grok.promptResult(
        'prompt-1',
        { stopReason: 'end_turn', _meta: { totalTokens: 104010 } },
        4
      ),
      // Turns that never sample, such as /compact, report 0.
      ...grok.openPrompt('prompt-2', 5).events,
      ...grok.promptResult('prompt-2', { stopReason: 'end_turn', _meta: { totalTokens: 0 } }, 6)
    ]
    expect(usedTokens(events)).toEqual([103795, 104010])
  })

  it("skips a new session's seed count and ends a captured turn on the prompt result's count", () => {
    expect(usedTokens(replay('s7-subagent-foreground.jsonl'))).toEqual([21342, 21388, 21471])
  })

  it('reads response billing on builds that never send the live count', () => {
    expect(usedTokens(replay('s1-basic.jsonl'))).toEqual([446 + 34176])
  })

  it('leaves the count unknown after /compact until a post-compaction count arrives', () => {
    const grok = lane()
    const reply = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } }
    const responded = { sessionId: SESSION, update: { sessionUpdate: 'response_completed' } }
    const first = grok.openPrompt('prompt-1', 1).promptId
    grok.notification(
      'session/update',
      { sessionId: SESSION, update: reply, _meta: { promptId: first, totalTokens: 104010 } },
      2
    )
    grok.notification('_x.ai/session_notification', responded, 3)
    grok.promptResult('prompt-1', { stopReason: 'end_turn', _meta: { totalTokens: 104010 } }, 4)
    const compact = grok.openPrompt('compact-1', 5, 'compact:1').promptId
    const summary = {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Compacted.' }
    }
    const events = [
      ...grok.notification(
        'session/update',
        { sessionId: SESSION, update: summary, _meta: { promptId: compact, totalTokens: 104010 } },
        6
      ),
      ...grok.notification('_x.ai/session_notification', responded, 7),
      ...grok.promptResult('compact-1', { stopReason: 'end_turn', _meta: { totalTokens: 0 } }, 8)
    ]
    const used = events.flatMap((event) =>
      event.type === 'context.usage' ? [event.usage.used?.kind] : []
    )
    expect(used).toEqual(['unknown'])
    grok.openPrompt('prompt-2', 9)
    const after = grok.notification(
      'session/update',
      { sessionId: SESSION, update: reply, _meta: { totalTokens: 9000 } },
      10
    )
    expect(usedTokens(after)).toEqual([9000])
  })

  it('applies window changes but not the seed count before the first response', () => {
    const grok = lane()
    const models = (currentModelId: string) => ({
      currentModelId,
      availableModels: [
        { modelId: 'a', name: 'A', _meta: { totalContextTokens: 256000 } },
        { modelId: 'b', name: 'B', _meta: { totalContextTokens: 2000000 } }
      ]
    })
    grok.contextModels(models('a'), 1)
    const { promptId } = grok.openPrompt('prompt-1', 2)
    const seed = { sessionId: SESSION, _meta: { promptId, totalTokens: 1445 } }
    const reply = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } }
    const held = [
      ...grok.notification('_x.ai/models/update', models('b'), 3),
      ...grok.notification('session/update', { ...seed, update: reply }, 4),
      // A first prompt cancelled before any response still reports the seed.
      ...grok.promptResult('prompt-1', { stopReason: 'cancelled', _meta: seed._meta }, 5)
    ]
    expect(usedTokens(held)).toEqual([])
    expect(held.filter((event) => event.type === 'context.usage')).toHaveLength(1)
    grok.openPrompt('prompt-2', 6)
    const live = [
      ...grok.notification(
        '_x.ai/session_notification',
        { sessionId: SESSION, update: { sessionUpdate: 'response_completed' } },
        7
      ),
      ...grok.promptResult('prompt-2', { stopReason: 'end_turn', _meta: { totalTokens: 21342 } }, 8)
    ]
    expect(
      live.flatMap((event) => (event.type === 'context.usage' ? [event.usage.window?.tokens] : []))
    ).toEqual([2000000])
    expect(usedTokens(live)).toEqual([21342])
  })
})
