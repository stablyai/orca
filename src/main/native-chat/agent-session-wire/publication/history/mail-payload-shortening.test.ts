import { it, expect } from 'vitest'
import { shortenedAgentJournalItem } from './agent-session-item-wire-form'
import { agentMessageTranscriptText } from '../../../../../shared/agent-session/view/messages/agent-message-display-text'

it.each([
  ['[important] details', true],
  ['"string literal', false]
] as const)('preserves the payload classification of %s when shortened', (prefix, visible) => {
  const payload = prefix + 'x'.repeat(4000) + (visible ? '' : '"')
  const item = shortenedAgentJournalItem(
    {
      itemId: 'mail',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: `Subject ${payload}` }],
        from: {
          kind: 'agent',
          senders: [],
          orchestration: {
            message: 'mail-notice',
            mailbox: 'term_reader',
            dispatchId: null,
            messages: [
              {
                messageId: 'm1',
                runId: 'r1',
                from: 'term_worker',
                content: { subject: [0, 7], payload: [8, 8 + payload.length] }
              }
            ]
          }
        }
      }
    },
    1024
  )
  if (item?.body.kind !== 'message' || !item.shortened) {
    throw new Error('Expected shortened mail')
  }
  const { blocks, from } = item.body
  expect(agentMessageTranscriptText(blocks, from, true).includes(prefix)).toBe(visible)
  expect(agentMessageTranscriptText(blocks, from, true, true)).toContain(prefix)
})
