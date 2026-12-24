import { describe, expect, it } from 'vitest'
import { OPENCODE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { AcpHistoryJournalOverlay } from '../history/acp-history-journal-overlay'
import type { AcpIdentifiedHistoryTurn } from '../history/acp-history-replay'
import { translateHistoryTurn, type AcpHistoryScope } from '../history/acp-history-translation'
import { createProviderTimelineAssembler } from '../../native-chat/agent-session-timeline/provider-timeline-assembler'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const SESSION = 'opencode-session-1'
const AGENT_CHUNK = 'agent_message_chunk'

function chunk(text: string, messageId = 'msg_1') {
  return {
    sessionUpdate: AGENT_CHUNK,
    messageId,
    content: { type: 'text', text }
  }
}

function textDeltas(events: readonly ProviderTimelineEvent[]) {
  return events.flatMap((event) =>
    event.type === 'text.delta' ? [{ channel: event.channel, text: event.text }] : []
  )
}

function liveHarness() {
  const overlay = new AcpHistoryJournalOverlay()
  const translator = new AcpTimelineTranslator({
    sessionId: SESSION,
    dialect: OPENCODE_ACP_DIALECT
  })
  const assembler = createProviderTimelineAssembler({
    sink: overlay.sink,
    sessionId: 'chat-1',
    agent: 'opencode',
    generation: 'gen-1',
    namespace: SESSION,
    schedule: () => () => {}
  })
  const apply = (events: readonly ProviderTimelineEvent[]) => {
    for (const event of events) {
      const result = assembler.apply(event)
      expect(result.admission.accepted).toBe(true)
      expect(result.dropped).toBeUndefined()
    }
    return events
  }
  apply(translator.openPrompt('prompt-1', 1).events)
  const notify = (update: Record<string, unknown>, at: number) =>
    apply(translator.notification('session/update', { sessionId: SESSION, update }, at))
  const finish = () => {
    apply(translator.promptResult('prompt-1', { stopReason: 'end_turn' }, 100))
    assembler.flush()
    assembler.dispose()
    return overlay.created().flatMap((item) => {
      const body = item.body
      if (body.kind !== 'message' || body.role === 'system') {
        return []
      }
      return [
        {
          role: body.role,
          text: body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('')
        }
      ]
    })
  }
  return { notify, finish }
}

const HISTORY_SCOPE: AcpHistoryScope = {
  sessionId: 'chat-1',
  agent: 'opencode',
  providerSessionId: SESSION,
  dialect: OPENCODE_ACP_DIALECT,
  identity: 'user-message-id'
}

function historyTurn(texts: readonly string[]): AcpIdentifiedHistoryTurn {
  const historyFrame = (sessionUpdate: string, messageId: string, text: string) => ({
    method: 'session/update',
    params: {
      sessionId: SESSION,
      update: { sessionUpdate, messageId, content: { type: 'text', text } }
    }
  })
  return {
    turn: 'prompt-1',
    user: {
      blocks: [{ type: 'text', text: 'hi' }],
      boundary: historyFrame('user_message_chunk', 'u_1', 'hi')
    },
    textOnly: true,
    observations: texts.map((text) => historyFrame(AGENT_CHUNK, 'msg_1', text)),
    messageIds: ['u_1', 'msg_1'],
    startedAt: 1
  }
}

function historyMessages(texts: readonly string[]) {
  const items = translateHistoryTurn(HISTORY_SCOPE, historyTurn(texts))
  return items.flatMap((item) => {
    const body = item.body
    if (body.kind !== 'message' || body.role === 'system' || body.role === 'user') {
      return []
    }
    return [
      {
        role: body.role,
        text: body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('')
      }
    ]
  })
}

describe('ACP prefilled think fallback in AcpTimelineTranslator', () => {
  it('buffers streaming reply text until the missing-open closing tag arrives', () => {
    const h = liveHarness()
    expect(textDeltas(h.notify(chunk('ows. The user asks.'), 2))).toEqual([])
    const split = textDeltas(h.notify(chunk(' </think>\n\n- やったこと: まとめた'), 3))
    expect(split).toEqual([
      { channel: 'reasoning', text: 'ows. The user asks. </think>' },
      { channel: 'assistant', text: '- やったこと: まとめた' }
    ])
    expect(h.finish()).toEqual([
      { role: 'reasoning', text: 'ows. The user asks. </think>' },
      { role: 'assistant', text: '- やったこと: まとめた' }
    ])
  })

  it('leaves normal <think>...</think> pairs unchanged', () => {
    const h = liveHarness()
    h.notify(chunk('思考を書く\n<think>思考</think>本文'), 2)
    expect(h.finish()).toEqual([{ role: 'assistant', text: '思考を書く\n<think>思考</think>本文' }])
  })

  it('buffers a tagless response and releases it as assistant text at turn end', () => {
    const h = liveHarness()
    expect(textDeltas(h.notify(chunk('こんにちは'), 2))).toEqual([])
    expect(textDeltas(h.notify(chunk('世界'), 3))).toEqual([])
    expect(h.finish()).toEqual([{ role: 'assistant', text: 'こんにちは世界' }])
  })

  it('keeps literal closing tags inside a code fence and inline code', () => {
    const h = liveHarness()
    const input = '例:\n```\n</think>\n```\n`</think>` はリテラル'
    h.notify(chunk(input), 2)
    expect(h.finish()).toEqual([{ role: 'assistant', text: input }])
  })

  it('splits at the first closing tag and keeps later ones in the body', () => {
    const h = liveHarness()
    h.notify(chunk('思考</think>本文</think>続き'), 2)
    expect(h.finish()).toEqual([
      { role: 'reasoning', text: '思考</think>' },
      { role: 'assistant', text: '本文</think>続き' }
    ])
  })

  it('applies the same split and end-of-turn flush while replaying history', () => {
    expect(historyMessages(['ows. Thinking', ' </think>\n- やったこと: x'])).toEqual([
      { role: 'reasoning', text: 'ows. Thinking </think>' },
      { role: 'assistant', text: '- やったこと: x' }
    ])
    expect(historyMessages(['通常', '応答'])).toEqual([{ role: 'assistant', text: '通常応答' }])
  })
})
