import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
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

/** A send the provider accepted under `providerItemId`; its row is keyed by `clientMessageId`. */
const accepted = (
  clientMessageId: string,
  providerItemId: string,
  answeredInTurn?: AgentJournalSubmission['answeredInTurn']
): AgentJournalSubmission => ({
  clientMessageId,
  fence: 1,
  payloadFingerprint: clientMessageId,
  dispatchState: 'accepted',
  providerItemId,
  reason: null,
  submittedAt: 1,
  resolvedAt: 2,
  ...(answeredInTurn ? { answeredInTurn } : {})
})

const lines = (
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[] = []
) => ownerChatLines({ items, submissions }, 0)

const OWNER_AND_REPLY = [
  { by: 'owner', text: 'Ship it today.' },
  { by: 'bot', text: 'On it.' }
]

describe('Tidy-up chats: a Home turn record and its thread-scoped opener', () => {
  it.each<[string, AgentJournalRenderItem['turnScope']]>([
    ['thread-scoped', { kind: 'thread' }],
    ['placed on its turn', { kind: 'turn', turnItemId: 'i-turn-1' }]
  ])("reads the owner's message and the bot's reply when the opener is %s", (_name, scope) => {
    const items = [
      turnRecord('i-turn-1', { turnId: 'prov-1', state: 'completed', userItemId: 'i-owner' }),
      message('i-owner', 'user', 'Ship it today.', scope),
      message('i-reply', 'assistant', 'On it.', { kind: 'turn', turnItemId: 'i-turn-1' })
    ]
    expect(lines(items)).toEqual(OWNER_AND_REPLY)
  })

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

describe('Tidy-up chats: a turn read through its provider records', () => {
  const sent = agentJournalSubmissionKey('send-1')

  it('pairs a Codex opener its record names by the provider id with its reply', () => {
    const turn = 'codex:thread-1:turn-1:0'
    const items = [
      message(sent, 'user', 'Ship it today.', { kind: 'thread' }),
      turnRecord(turn, {
        turnId: 'turn-1',
        state: 'completed',
        userItemId: 'codex:thread-1:turn-1:1'
      }),
      message('i-reply', 'assistant', 'On it.', { kind: 'turn', turnItemId: turn })
    ]
    expect(lines(items, [accepted('send-1', 'codex:thread-1:turn-1:1')])).toEqual(OWNER_AND_REPLY)
  })

  it("pairs a Claude opener its record names by the provider's message id with its reply", () => {
    const items = [
      message(sent, 'user', 'Ship it today.', { kind: 'thread' }),
      turnRecord('i-turn-1', { turnId: 'prov-1', state: 'completed', userItemId: 'msg_01abc' }),
      message('i-reply', 'assistant', 'On it.', { kind: 'turn', turnItemId: 'i-turn-1' })
    ]
    expect(lines(items, [accepted('send-1', 'msg_01abc')])).toEqual(OWNER_AND_REPLY)
  })

  it.each<[string, Pick<AgentJournalMessageItem, 'memorySource' | 'from' | 'origin'>]>([
    ['a connector message', { memorySource: 'GitHub acme/app, carol' }],
    ['mail', { from: { kind: 'agent', senders: [], orchestration: null } }]
  ])("keeps the reply out of an owner's turn that took %s as a steer", (_name, extra) => {
    const steer = agentJournalSubmissionKey('send-2')
    const items = [
      turnRecord('i-turn-1', { turnId: 'prov-1', state: 'completed', userItemId: 'i-owner' }),
      message('i-owner', 'user', 'Ship it today.', { kind: 'thread' }),
      message(steer, 'user', 'Deploy failed.', { kind: 'thread' }, extra),
      message('i-reply', 'assistant', 'On it.', { kind: 'turn', turnItemId: 'i-turn-1' })
    ]
    const submissions = [accepted('send-2', 'prov-steer', { turnItemId: 'i-turn-1', via: 'steer' })]
    expect(lines(items, submissions)).toEqual([{ by: 'owner', text: 'Ship it today.' }])
  })

  it('keeps the reply out of a turn that took a steer whose row is not read', () => {
    const items = [
      turnRecord('i-turn-1', { turnId: 'prov-1', state: 'completed', userItemId: 'i-owner' }),
      message('i-owner', 'user', 'Ship it today.', { kind: 'thread' }),
      message('i-reply', 'assistant', 'On it.', { kind: 'turn', turnItemId: 'i-turn-1' })
    ]
    const submissions = [accepted('send-2', 'prov-steer', { turnItemId: 'i-turn-1', via: 'steer' })]
    expect(lines(items, submissions)).toEqual([{ by: 'owner', text: 'Ship it today.' }])
  })

  it("still reads a reply when the owner's own steer joined the turn", () => {
    const steer = agentJournalSubmissionKey('send-2')
    const items = [
      turnRecord('i-turn-1', { turnId: 'prov-1', state: 'completed', userItemId: 'i-owner' }),
      message('i-owner', 'user', 'Ship it today.', { kind: 'thread' }),
      message(steer, 'user', 'And tag it.', { kind: 'thread' }),
      message('i-reply', 'assistant', 'On it.', { kind: 'turn', turnItemId: 'i-turn-1' })
    ]
    const submissions = [accepted('send-2', 'prov-steer', { turnItemId: 'i-turn-1', via: 'steer' })]
    expect(lines(items, submissions)).toEqual([
      { by: 'owner', text: 'Ship it today.' },
      { by: 'owner', text: 'And tag it.' },
      { by: 'bot', text: 'On it.' }
    ])
  })
})
