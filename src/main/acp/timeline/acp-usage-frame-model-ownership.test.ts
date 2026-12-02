import { describe, expect, it } from 'vitest'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'
import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'

const SESSION = 'session-1'
const update = (value: unknown) => ({ sessionId: SESSION, update: value })
const usage = (used: number) => update({ sessionUpdate: 'usage_update', size: 200000, used })
const reply = (text: string) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

function lane(): AcpTimelineTranslator {
  return new AcpTimelineTranslator({ sessionId: SESSION, dialect: GENERIC_ACP_DIALECT })
}

function usageOf(events: ProviderTimelineEvent[]): AgentSessionContextUsage | undefined {
  const event = events.find((candidate) => candidate.type === 'context.usage')
  return event?.type === 'context.usage' ? event.usage : undefined
}

describe('the model a usage frame belongs to', () => {
  it('keeps the model of the turn the frame reports in', () => {
    const translator = lane()
    translator.setModel('model-a')
    translator.openPrompt('prompt-1', 1)
    translator.notification('session/update', reply('hi'), 2)
    const events = translator.notification('session/update', usage(190000), 3)
    expect(usageOf(events)).toMatchObject({
      window: { tokens: 200000, model: 'model-a' },
      used: { windowTokens: 200000, model: 'model-a' }
    })
  })

  it('names no model for a frame that arrives before its turn produced anything', () => {
    const translator = lane()
    translator.setModel('model-a')
    translator.openPrompt('prompt-1', 1)
    translator.notification('session/update', reply('hi'), 2)
    translator.promptResult('prompt-1', { stopReason: 'end_turn' }, 3)
    // The next turn runs on another model; the earlier turn's usage frame arrives late.
    translator.setModel('model-b')
    translator.openPrompt('prompt-2', 4)
    const events = translator.notification('session/update', usage(190000), 5)
    // The frame keeps the window the agent reported, but claims no model it cannot own.
    expect(usageOf(events)).toMatchObject({
      window: { tokens: 200000 },
      used: { windowTokens: 200000 }
    })
    const reported = usageOf(events)
    expect(reported?.window?.model).toBeUndefined()
    expect(reported?.used?.kind === 'estimate' ? reported.used.model : undefined).toBeUndefined()
  })
})
