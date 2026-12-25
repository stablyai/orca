import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { ownerChatLines } from './bot-memory-tidy-up'

const message = (
  itemId: string,
  role: 'user' | 'assistant',
  text: string,
  turnScope: AgentJournalRenderItem['turnScope'],
  extra: Pick<AgentJournalMessageItem, 'memorySource' | 'from' | 'origin'> = {}
): AgentJournalRenderItem => {
  const body: AgentJournalItemBody = {
    kind: 'message',
    role,
    blocks: [{ type: 'text', text }],
    ...extra
  }
  return {
    itemId,
    revision: 1,
    body,
    sequence: 1,
    observedAt: 10,
    ...(turnScope ? { turnScope } : {})
  }
}

const turnRecord = (
  itemId: string,
  fields: Pick<AgentJournalTurnItem, 'turnId' | 'state'> &
    Partial<Pick<AgentJournalTurnItem, 'userItemId'>>
): AgentJournalRenderItem => {
  const body: AgentJournalItemBody = { kind: 'turn', ...fields }
  return {
    itemId,
    revision: 1,
    body,
    sequence: 0,
    observedAt: 10,
    turnScope: { kind: 'thread' }
  }
}

const lines = (
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[] = []
) => ownerChatLines({ items, submissions }, 0)

describe('Tidy-up chats: a Home turn record and its thread-scoped opener', () => {
  it.each([
    [
      'a turn whose opener a message from outside carries',
      [
        turnRecord('i-turn-1', { turnId: 'prov-1', state: 'completed', userItemId: 'i-mail' }),
        message(
          'i-mail',
          'user',
          'Deploy failed.',
          { kind: 'thread' },
          { memorySource: 'GitHub acme/app, carol' }
        ),
        message('i-reply', 'assistant', 'Looking.', { kind: 'turn', turnItemId: 'i-turn-1' })
      ]
    ],
    [
      'a turn whose record names no opener',
      [
        turnRecord('i-turn-1', { turnId: 'prov-1', state: 'completed' }),
        message('i-owner', 'user', 'Ship it today.', { kind: 'thread' }),
        message('i-reply', 'assistant', 'On it.', { kind: 'turn', turnItemId: 'i-turn-1' })
      ]
    ],
    [
      'a turn whose record names an opener no row carries',
      [
        turnRecord('i-turn-1', {
          turnId: 'prov-1',
          state: 'completed',
          userItemId: 'i-gone'
        }),
        message('i-owner', 'user', 'Ship it today.', { kind: 'thread' }),
        message('i-reply', 'assistant', 'On it.', { kind: 'turn', turnItemId: 'i-turn-1' })
      ]
    ],
    [
      'a turn the provider opened with no owner message at all',
      [
        turnRecord('i-turn-1', { turnId: 'prov-1', state: 'completed' }),
        message('i-reply', 'assistant', 'Scheduled job done.', {
          kind: 'turn',
          turnItemId: 'i-turn-1'
        })
      ]
    ]
  ])('keeps the reply out of %s', (_name, items) => {
    expect(lines(items).filter(({ by }) => by === 'bot')).toEqual([])
  })

  it.each<[string, Pick<AgentJournalMessageItem, 'memorySource' | 'from' | 'origin'>]>([
    ['mail', { from: { kind: 'agent', senders: [], orchestration: null } }],
    ['a connector message', { origin: 'connector' }],
    ['an automation run', { origin: 'automation-run' }]
  ])('keeps the reply out of a turn %s opened', (_name, extra) => {
    const items = [
      turnRecord('i-turn-1', { turnId: 'prov-1', state: 'completed', userItemId: 'i-in' }),
      message('i-in', 'user', 'Deploy failed.', { kind: 'thread' }, extra),
      message('i-reply', 'assistant', 'Looking.', { kind: 'turn', turnItemId: 'i-turn-1' })
    ]
    expect(lines(items)).toEqual([])
  })
})
