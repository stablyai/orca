import { describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  connectorReplyConversationKey,
  supersededEmptyConversations
} from '../../shared/agent-session/journal/journal-connector-reply-turn'
import { recordJournalConnectorReplies } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import { endedTurn } from './external-conversation-ended-turn'
import type { ConversationChat } from './external-conversation-chat'
import {
  NOW,
  SLACK,
  admit,
  installReplyMatrix,
  start,
  submissionOf,
  target
} from './connector-reply-matrix.test-fixture'

installReplyMatrix()

const ACCOUNT = 'account-acct-1'
const THREAD_A = { source: 'slack', externalId: 'T_TEST:C_MAIN:1700000001.000001:U_HELPER' }
const THREAD_B = { source: 'slack', externalId: 'T_TEST:C_MAIN:1700000002.000002:U_HELPER' }

function messageBody(
  deliveryId: string,
  conversation: { source: string; externalId: string } = THREAD_A,
  directedSlack = false
): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: `request ${deliveryId}` }],
    origin: 'connector',
    connectorConversation: conversation,
    connectorDelivery: {
      account: ACCOUNT,
      conversation,
      deliveryId,
      ...(directedSlack ? { directedSlack: [{ deliveryId }] } : {})
    }
  }
}

function userItem(
  messageId: string,
  sequence: number,
  body: AgentJournalMessageItem,
  turnScope?: AgentJournalRenderItem['turnScope']
): AgentJournalRenderItem {
  return {
    itemId: agentJournalSubmissionKey(messageId),
    revision: 1,
    body,
    sequence,
    observedAt: NOW + sequence,
    ...(turnScope ? { turnScope } : {})
  }
}

function turnItem(
  turnId: string,
  openerMessageId: string,
  sequence: number,
  state: 'running' | 'completed'
): AgentJournalRenderItem {
  return {
    itemId: turnId,
    revision: 1,
    body: {
      kind: 'turn',
      turnId,
      userItemId: agentJournalSubmissionKey(openerMessageId),
      state,
      ...(state === 'completed'
        ? { outcome: 'success' as const, completedAt: NOW + sequence }
        : {}),
      startedAt: NOW + sequence - 1
    },
    sequence,
    observedAt: NOW + sequence
  }
}

function asChat(chat: ReturnType<typeof start>['chat']): ConversationChat {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: endedTurn uses only journalReads from ConversationChat.
  return chat as never
}

describe('superseded empty turn fallback', () => {
  it('resolves Turn 1 to silent unattributed without triggering retry when a follow-up from the same conversation was handed into Turn 1', async () => {
    const retrySend = vi.fn(async () => 'accepted' as const)
    const p = start({ bot: true, retry: { send: retrySend } })
    const b1 = messageBody('d1', THREAD_A, true)
    const b2 = messageBody('d2', THREAD_A, true)
    admit(p.db, 'm1', b1)
    admit(p.db, 'm2', b2)

    p.show(
      [
        userItem('m1', 1, b1),
        userItem('m2', 2, b2, { kind: 'turn', turnItemId: 'turn-1' }),
        turnItem('turn-1', 'm1', 3, 'completed')
      ],
      [
        submissionOf('m1'),
        { ...submissionOf('m2'), dispatchState: 'pending', handedOverAt: NOW + 2 }
      ]
    )

    const read = await endedTurn(asChat(p.chat), target.sessionId, 'turn-1', {
      epoch: target.epoch,
      sequence: 3
    })
    expect(read.supersededEmpty?.has(connectorReplyConversationKey(ACCOUNT, THREAD_A))).toBe(true)

    await p.fillTurn({
      sessionId: target.sessionId,
      turnItemId: 'turn-1',
      stamps: read.stamps ?? [],
      openerItemId: read.opener?.itemId,
      outcome: 'success',
      prose: '',
      toolsRan: false,
      bot: true,
      live: true,
      turnStartedAt: NOW,
      askedBy: { origin: 'connector', connectorConversation: THREAD_A },
      supersededEmpty: read.supersededEmpty,
      links: []
    })

    expect(retrySend).not.toHaveBeenCalled()
    expect(
      (await p.journal.read(target.sessionId)).map((r) => [r.deliveryId, r.fill?.outcome])
    ).toEqual([
      ['d1', 'unattributed'],
      ['d2', undefined]
    ])
  })

  it('suppresses Turn 1 when Turn 2 is already open past cursor.sequence, and still gives Turn 2 no_answer if Turn 2 also ends empty', async () => {
    const p = start({ bot: true })
    const b1 = messageBody('d1', THREAD_A, true)
    const b2 = messageBody('d2', THREAD_A, true)
    admit(p.db, 'm1', b1)
    admit(p.db, 'm2', b2)

    // Turn 1 closed at seq 3; Turn 2 opened at seq 5 (past Turn 1's cursor.sequence).
    p.show(
      [
        userItem('m1', 1, b1),
        turnItem('turn-1', 'm1', 3, 'completed'),
        userItem('m2', 4, b2),
        turnItem('turn-2', 'm2', 5, 'running')
      ],
      [submissionOf('m1'), submissionOf('m2')]
    )

    const read1 = await endedTurn(asChat(p.chat), target.sessionId, 'turn-1', {
      epoch: target.epoch,
      sequence: 3
    })
    await p.fillTurn({
      sessionId: target.sessionId,
      turnItemId: 'turn-1',
      stamps: read1.stamps ?? [],
      openerItemId: read1.opener?.itemId,
      outcome: 'success',
      prose: '',
      bot: true,
      supersededEmpty: read1.supersededEmpty,
      links: []
    })

    // Turn 2 now also completes empty with no further follow-up.
    p.show(
      [
        userItem('m1', 1, b1),
        turnItem('turn-1', 'm1', 3, 'completed'),
        userItem('m2', 4, b2),
        turnItem('turn-2', 'm2', 6, 'completed')
      ],
      [submissionOf('m1'), submissionOf('m2')]
    )
    const read2 = await endedTurn(asChat(p.chat), target.sessionId, 'turn-2', {
      epoch: target.epoch,
      sequence: 6
    })
    expect(read2.supersededEmpty).toBeUndefined()

    await p.fillTurn({
      sessionId: target.sessionId,
      turnItemId: 'turn-2',
      stamps: read2.stamps ?? [],
      openerItemId: read2.opener?.itemId,
      outcome: 'success',
      prose: '',
      bot: true,
      supersededEmpty: read2.supersededEmpty,
      links: []
    })

    expect(
      (await p.journal.read(target.sessionId)).map((r) => [r.deliveryId, r.fill?.outcome])
    ).toEqual([
      ['d1', 'unattributed'],
      ['d2', 'no_answer']
    ])
  })

  it('suppresses Turn 1 when a live queued follow-up row exists for the same conversation', async () => {
    const p = start({ bot: true })
    const b1 = messageBody('d1', THREAD_A)
    admit(p.db, 'm1', b1)
    recordJournalConnectorReplies(p.db, target, 'm2-card', true, {
      ...b1,
      connectorDelivery: { account: ACCOUNT, conversation: THREAD_A, deliveryId: 'd2' }
    })

    await p.fillTurn({
      sessionId: target.sessionId,
      turnItemId: 'turn-1',
      stamps: [b1.connectorDelivery!],
      openerItemId: agentJournalSubmissionKey('m1'),
      outcome: 'success',
      prose: '',
      bot: true,
      links: []
    })
    expect(
      (await p.journal.read(target.sessionId)).find((r) => r.deliveryId === 'd1')?.fill?.outcome
    ).toBe('unattributed')
  })

  it('does not suppress Turn 1 when a queued follow-up send was rejected', async () => {
    const p = start({ bot: true })
    const b1 = messageBody('d1', THREAD_A)
    admit(p.db, 'm1', b1)
    recordJournalConnectorReplies(p.db, target, 'm2-card', true, {
      ...b1,
      connectorDelivery: { account: ACCOUNT, conversation: THREAD_A, deliveryId: 'd2' }
    })

    await p.fillTurn({
      sessionId: target.sessionId,
      turnItemId: 'turn-1',
      stamps: [b1.connectorDelivery!],
      openerItemId: agentJournalSubmissionKey('m1'),
      outcome: 'success',
      prose: '',
      bot: true,
      nonLiveMessageIds: new Set(['m2-card']),
      links: []
    })
    expect(
      (await p.journal.read(target.sessionId)).find((r) => r.deliveryId === 'd1')?.fill?.outcome
    ).toBe('no_answer')
  })

  it('resolves a held empty-turn retry in heldAnswer to unattributed when Turn 2 opened for the same conversation', async () => {
    const p = start({ bot: true, retry: { send: async () => 'refused' } })
    const b1 = messageBody('d1', THREAD_A, true)
    const b2 = messageBody('d2', THREAD_A, true)
    admit(p.db, 'm1', b1)
    admit(p.db, 'm2', b2)

    await p.journal.holdForRetry({
      keys: [{ account: ACCOUNT, deliveryId: 'd1' }],
      claims: [],
      cut: { turnId: 'turn-1', kind: 'restart' }
    })

    p.show(
      [
        userItem('m1', 1, b1),
        turnItem('turn-1', 'm1', 2, 'completed'),
        userItem('m2', 3, b2, { kind: 'turn', turnItemId: 'turn-1' }),
        turnItem('turn-2', 'm2', 4, 'running')
      ],
      [submissionOf('m1'), { ...submissionOf('m2'), dispatchState: 'pending' }]
    )

    await p.recovery.boot()

    const rows = await p.journal.read(target.sessionId)
    expect(rows.find((r) => r.deliveryId === 'd1')?.fill?.outcome).toBe('unattributed')
    expect(rows.find((r) => r.deliveryId === 'd2')?.fill).toBeUndefined()
  })

  it('resolves a held empty-turn retry in heldAnswer to unattributed when a live queued follow-up waits in the outbox', async () => {
    const p = start({ bot: true, retry: { send: async () => 'refused' } })
    const b1 = messageBody('d1', THREAD_A, true)
    const b2 = messageBody('d2-queued', THREAD_A, true)
    admit(p.db, 'm1', b1)
    recordJournalConnectorReplies(p.db, target, 'm2-queued', true, b2)

    await p.journal.holdForRetry({
      keys: [{ account: ACCOUNT, deliveryId: 'd1' }],
      claims: [],
      cut: { turnId: 'turn-1', kind: 'restart' }
    })

    p.show([userItem('m1', 1, b1), turnItem('turn-1', 'm1', 2, 'completed')], [submissionOf('m1')])
    await p.recovery.boot()

    const rows = await p.journal.read(target.sessionId)
    expect(rows.find((r) => r.deliveryId === 'd1')?.fill?.outcome).toBe('unattributed')
    expect(rows.find((r) => r.deliveryId === 'd2-queued')?.fill).toBeUndefined()
  })

  it('does NOT suppress no_answer when the follow-up was absorbed into Turn 1 via answeredInTurn, is from a different conversation, or Turn 1 wrote prose', async () => {
    const b1 = messageBody('d1', THREAD_A)
    const b2Same = messageBody('d2', THREAD_A)
    const b2Other = messageBody('d3', THREAD_B)

    // 1) Absorbed steer (answeredInTurn === turn-1) with no Turn 2 -> NOT superseded.
    const absorbed = supersededEmptyConversations(
      {
        items: [
          userItem('m1', 1, b1),
          userItem('m2', 2, b2Same, { kind: 'turn', turnItemId: 'turn-1' }),
          turnItem('turn-1', 'm1', 3, 'completed')
        ],
        submissions: [
          submissionOf('m1'),
          {
            ...submissionOf('m2'),
            answeredInTurn: { turnItemId: 'turn-1', via: 'steer' }
          }
        ]
      },
      'turn-1',
      agentJournalSubmissionKey('m1')
    )
    expect(absorbed.has(connectorReplyConversationKey(ACCOUNT, THREAD_A))).toBe(false)

    // 2) Follow-up from a different conversation (THREAD_B) does NOT suppress THREAD_A.
    const otherThread = supersededEmptyConversations(
      {
        items: [
          userItem('m1', 1, b1),
          userItem('m3', 2, b2Other, { kind: 'turn', turnItemId: 'turn-1' }),
          turnItem('turn-1', 'm1', 3, 'completed'),
          turnItem('turn-2', 'm3', 4, 'running')
        ],
        submissions: [submissionOf('m1'), { ...submissionOf('m3'), dispatchState: 'pending' }]
      },
      'turn-1',
      agentJournalSubmissionKey('m1')
    )
    expect(otherThread.has(connectorReplyConversationKey(ACCOUNT, THREAD_A))).toBe(false)
    expect(otherThread.has(connectorReplyConversationKey(ACCOUNT, THREAD_B))).toBe(true)

    // 3) Turn 1 with non-empty prose still resolves to answered even when supersededEmpty includes its conversation.
    const p = start({ bot: true })
    const bSlack = messageBody('d-prose', SLACK)
    admit(p.db, 'm-prose', bSlack)
    await p.fillTurn({
      sessionId: target.sessionId,
      turnItemId: 'turn-prose',
      stamps: [bSlack.connectorDelivery!],
      openerItemId: agentJournalSubmissionKey('m-prose'),
      outcome: 'success',
      prose: 'Partial answer from Turn 1.',
      bot: true,
      supersededEmpty: new Set([connectorReplyConversationKey(ACCOUNT, SLACK)]),
      links: []
    })
    const row = (await p.journal.read(target.sessionId)).find((r) => r.deliveryId === 'd-prose')
    expect(row?.fill?.outcome).toBe('answered')
    expect(row?.fill?.prose).toBe('Partial answer from Turn 1.')
  })
})
