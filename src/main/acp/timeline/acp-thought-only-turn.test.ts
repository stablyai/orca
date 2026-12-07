import { describe, expect, it } from 'vitest'
import { GEMINI_ACP_DIALECT } from '../acp-dialects/gemini-dialect'
import { AcpHistoryJournalOverlay } from '../history/acp-history-journal-overlay'
import { createProviderTimelineAssembler } from '../../native-chat/agent-session-timeline/provider-timeline-assembler'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { PromptResponse, SessionUpdate } from '../generated/acp-protocol.generated'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const thought = (text: string): SessionUpdate => ({
  sessionUpdate: 'agent_thought_chunk',
  content: { type: 'text', text }
})
const reply = (text: string): SessionUpdate => ({
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text }
})
const tool: SessionUpdate = { sessionUpdate: 'tool_call', toolCallId: 'read-1', title: 'Read' }

function runTurn(
  updates: readonly SessionUpdate[],
  stopReason: PromptResponse['stopReason'] = 'end_turn',
  replay = false
) {
  const overlay = new AcpHistoryJournalOverlay()
  const translator = new AcpTimelineTranslator({
    sessionId: 'gemini-session',
    dialect: GEMINI_ACP_DIALECT
  })
  const assembler = createProviderTimelineAssembler({
    sink: overlay.sink,
    sessionId: 'chat-1',
    agent: 'gemini',
    generation: 'generation-1',
    namespace: 'gemini-session',
    schedule: () => () => {}
  })
  const apply = (events: readonly ProviderTimelineEvent[]) => {
    for (const event of events) {
      expect(assembler.apply(event).admission.accepted).toBe(true)
    }
  }
  apply(translator.openPrompt('input-1', 1).events)
  updates.forEach((update, index) => {
    apply(
      translator.notification(
        'session/update',
        {
          sessionId: 'gemini-session',
          update,
          ...(replay ? { _meta: { isReplay: true } } : {})
        },
        index + 2
      )
    )
  })
  apply(translator.promptResult('input-1', { stopReason }, updates.length + 2))
  apply(translator.promptResult('input-1', { stopReason }, updates.length + 3))
  assembler.dispose()
  return overlay
    .created()
    .filter(({ body }) => body.kind === 'status' && body.presentation === 'turn-notice')
}

describe('Gemini ACP successful prompts with incomplete output', () => {
  it.each([[thought('Some reasoning')], [thought('Some reasoning'), reply(' \t\n')]])(
    'journals exactly one recoverable warning for a thought-only completion',
    (...updates) => {
      expect(runTurn(updates).map(({ body }) => body)).toEqual([
        {
          kind: 'status',
          tone: 'warning',
          presentation: 'turn-notice',
          text: 'The agent finished thinking without sending a reply. Ask it to send the final reply.'
        }
      ])
    }
  )

  it('does not mistake tool work, a visible reply, empty thoughts, replay or cancellation for a thought-only completion', () => {
    expect(runTurn([thought('Think'), tool])).toEqual([])
    expect(runTurn([thought('Think'), reply('Final answer.  ')])).toEqual([])
    expect(runTurn([thought(' \n '), reply(' ')])).toEqual([])
    expect(runTurn([thought('Older thought')], 'end_turn', true)).toEqual([])
    expect(runTurn([thought('Think')], 'cancelled')).toEqual([])
  })
})
