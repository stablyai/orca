import { describe, expect, it } from 'vitest'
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

  it('does NOT let an already-run queued row from an earlier turn silence a later empty turn in conversationReplyFill', async () => {
    const p = start({ bot: true })
    const bEarlier = messageBody('d-earlier', THREAD_A, true)
    const bLater = messageBody('d-later', THREAD_A, true)
    // Queued request B kept queued=1 after running in Turn 1, and Turn 1's async fill has not finished yet.
    recordJournalConnectorReplies(p.db, target, 'card-earlier', true, bEarlier)
    admit(p.db, 'm-later', bLater)

    p.show(
      [
        userItem('s-earlier', 1, bEarlier),
        turnItem('turn-1', 's-earlier', 2, 'completed'),
        userItem('m-later', 3, bLater),
        turnItem('turn-2', 'm-later', 4, 'completed')
      ],
      [
        {
          ...submissionOf('s-earlier'),
          queuedMessageId: 'card-earlier',
          handoverRecorded: true,
          handedOverAt: NOW + 1,
          submittedSequence: 1
        },
        { ...submissionOf('m-later'), submittedSequence: 3 }
      ]
    )

    const read2 = await endedTurn(asChat(p.chat), target.sessionId, 'turn-2', {
      epoch: target.epoch,
      sequence: 4
    })
    expect(read2.startedMessageIds?.has('card-earlier')).toBe(true)

    await p.fillTurn({
      sessionId: target.sessionId,
      turnItemId: 'turn-2',
      stamps: read2.stamps ?? [],
      openerItemId: read2.opener?.itemId,
      outcome: 'success',
      prose: '',
      bot: true,
      supersededEmpty: read2.supersededEmpty,
      nonLiveMessageIds: read2.nonLiveMessageIds,
      startedMessageIds: read2.startedMessageIds,
      links: []
    })

    const rows = await p.journal.read(target.sessionId)
    expect(rows.find((r) => r.deliveryId === 'd-later')?.fill?.outcome).toBe('no_answer')
  })
})
