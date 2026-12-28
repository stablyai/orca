import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import { desktopChatMessages } from './desktop-chat-messages'

it('keeps the last correction without exposing cleared, queued or private journal text', () => {
  const message = (sequence: number, text: string): AgentJournalRenderItem => ({
    sequence,
    itemId: String(sequence),
    revision: 1,
    observedAt: sequence,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  })
  const items: AgentJournalRenderItem[] = [
    message(1, 'before clear'),
    {
      ...message(2, ''),
      body: {
        kind: 'status',
        text: 'cleared',
        contextClear: { operationId: 'clear', afterFence: 1, clearedAt: 2 }
      }
    },
    { ...message(3, 'child'), agentId: 'child' },
    {
      ...message(4, ''),
      body: { kind: 'message', role: 'reasoning', blocks: [{ type: 'text', text: 'private' }] }
    },
    { ...message(5, 'pending'), itemId: agentJournalSubmissionKey('draft') },
    {
      ...message(6, ''),
      body: {
        kind: 'message',
        role: 'assistant',
        state: 'running',
        blocks: [{ type: 'text', text: 'checking' }]
      }
    },
    message(7, 'keep the original form')
  ]
  const entries = desktopChatMessages(
    {
      items,
      submissions: [
        {
          clientMessageId: 'draft',
          dispatchState: 'pending',
          fence: 1,
          payloadFingerprint: 'test',
          providerItemId: null,
          reason: null,
          submittedAt: 5,
          resolvedAt: null,
          acceptedSequence: 5
        }
      ]
    },
    20
  )
  expect(entries).toEqual([
    { role: 'assistant', text: 'checking', observedAt: 6, incomplete: true },
    { role: 'user', text: 'keep the original form', observedAt: 7 }
  ])
})
