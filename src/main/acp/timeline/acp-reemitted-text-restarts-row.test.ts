import { expect, it } from 'vitest'
import { AcpHistoryJournalOverlay } from '../history/acp-history-journal-overlay'
import { createProviderTimelineAssembler } from '../../native-chat/agent-session-timeline/provider-timeline-assembler'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { AcpTimelineTranslator } from './acp-timeline-translator'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'

// Hermes re-emits the reasoning block and the full answer under one messageId at completion, so the
// answer's stream re-sends text it already holds; planAppend then restarts the row instead of
// storing the answer twice, which painted the prose above and below the collapsed Reasoning panel.
const message = (messageId: string, text: string) => ({
  sessionUpdate: 'agent_message_chunk',
  messageId,
  content: { type: 'text', text }
})
const thought = (messageId: string, text: string) => ({
  sessionUpdate: 'agent_thought_chunk',
  messageId,
  content: { type: 'text', text }
})

it('restarts a named row when the provider re-sends text it already holds (#64312)', () => {
  const overlay = new AcpHistoryJournalOverlay()
  const translator = new AcpTimelineTranslator({
    sessionId: 'sess-1',
    dialect: GENERIC_ACP_DIALECT
  })
  const assembler = createProviderTimelineAssembler({
    sink: overlay.sink,
    sessionId: 'chat-1',
    agent: 'generic',
    generation: 'gen-1',
    namespace: 'sess-1',
    schedule: () => () => {}
  })
  const apply = (events: readonly ProviderTimelineEvent[]) => {
    for (const event of events) {
      expect(assembler.apply(event).admission.accepted).toBe(true)
    }
  }
  apply(translator.openPrompt('prompt-1', 1).events)
  const updates = [
    thought('m1', 'Thinking hard.'),
    message('m1', 'The answer.'),
    // Completion re-emits the reasoning block and the full answer under the same messageId.
    thought('m1', 'Thinking hard.'),
    message('m1', 'The answer.')
  ]
  updates.forEach((update, index) => {
    apply(translator.notification('session/update', { sessionId: 'sess-1', update }, index + 2))
  })
  apply(translator.promptResult('prompt-1', { stopReason: 'end_turn' }, updates.length + 2))
  assembler.dispose()
  const answers = overlay.created().flatMap((item) => {
    if (item.body.kind !== 'message' || item.body.role !== 'assistant') {
      return []
    }
    return item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  })
  expect(answers).toEqual(['The answer.'])
})
