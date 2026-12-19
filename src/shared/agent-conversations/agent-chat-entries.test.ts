import { expect, it } from 'vitest'
import { transcriptEntries } from '../../main/runtime/agent-conversations/agent-conversation-read'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalResolution
} from '../agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../agent-session/journal/agent-session-message-source'
import { agentChatEntryOf } from './agent-chat-entries'
import type { AgentReadAuthorType } from './agent-conversation-contracts'

const user: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'You have 1 orchestration message' }]
}

function expectAuthor(body: AgentJournalItemBody, authorType: AgentReadAuthorType): void {
  const entry = agentChatEntryOf(
    { itemId: 'row-7', observedAt: 1700000000123, revision: 1, sequence: 7, body },
    () => true
  )
  expect(entry).toMatchObject({ id: 'row-7', createdAt: 1700000000123, authorType })
}

it('uses the journal role and sender even when the same words look like a relay', () => {
  const from: AgentMessageSource = { kind: 'agent', senders: [], orchestration: null }
  expectAuthor(user, 'human')
  expectAuthor({ ...user, role: 'assistant' }, 'bot')
  expectAuthor({ ...user, role: 'system' }, 'system')
  expectAuthor({ ...user, from }, 'relay')
  expectAuthor({ ...user, from, origin: 'connector' }, 'relay')
  expectAuthor({ ...user, from, origin: 'automation-run' }, 'relay')
})

it('distinguishes owner input from host-initiated messages and idle compaction', () => {
  expectAuthor({ ...user, origin: 'card-answer' }, 'human')
  expectAuthor({ ...user, origin: 'connector' }, 'human')
  expectAuthor({ ...user, origin: 'automation-run' }, 'system')
  expectAuthor({ ...user, origin: 'bot-created' }, 'system')
  expectAuthor({ ...user, origin: 'took-over' }, 'system')
  expectAuthor({ ...user, command: { name: 'compact' } }, 'human')
  expectAuthor({ ...user, command: { name: 'compact', idle: true } }, 'system')
})

it('attributes clear dividers and errors to Orca and tool calls and prompts to the bot', () => {
  const resolution: AgentJournalResolution = {
    state: 'pending',
    selectedOptionId: null,
    resolvedBy: null,
    resolvedAt: null
  }
  const contextClear = { operationId: 'clear', afterFence: 1, clearedAt: 100 }
  expectAuthor({ kind: 'status', text: '/clear', contextClear }, 'system')
  expectAuthor({ kind: 'status', text: 'Failed', tone: 'error' }, 'system')
  expectAuthor({ kind: 'tool-call', name: 'Read', input: {}, state: 'completed' }, 'bot')
  expectAuthor({ kind: 'approval', title: 'Allow?', detail: null, options: [], resolution }, 'bot')
  expectAuthor({ kind: 'question', question: 'Which?', options: [], resolution }, 'bot')
})

it('omits an empty journal ID and a non-finite observation time', () => {
  const entry = agentChatEntryOf(
    { itemId: '', observedAt: Number.NaN, revision: 1, sequence: 1, body: user },
    () => false
  )
  expect(entry).toMatchObject({ authorType: 'human' })
  expect(entry).not.toHaveProperty('id')
  expect(entry).not.toHaveProperty('createdAt')
})

it('keeps transcript IDs and known timestamps and attributes entries by role', () => {
  const entries = transcriptEntries([
    { id: 'u1', timestamp: 0, role: 'user', source: 'transcript', blocks: user.blocks },
    {
      id: 'a2',
      timestamp: 1700000000456,
      role: 'assistant',
      source: 'transcript',
      blocks: [{ type: 'tool-call', name: 'Read', input: {} }]
    },
    { id: 's3', timestamp: null, role: 'system', source: 'transcript', blocks: user.blocks }
  ])
  expect(entries).toMatchObject([
    { id: 'u1', createdAt: 0, authorType: 'human' },
    { id: 'a2', createdAt: 1700000000456, authorType: 'bot', tools: [{ name: 'Read' }] },
    { id: 's3', authorType: 'system' }
  ])
  expect(entries[2]).not.toHaveProperty('createdAt')
})
