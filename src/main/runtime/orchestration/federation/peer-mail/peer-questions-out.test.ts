import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { recordPeerQuestionOut, tellUnpairedPeerQuestions } from './peer-questions-out'
import { storePeerReply } from './peer-reply-store'

describe('questions asked of an agent on a paired computer', () => {
  let db: OrchestrationDb
  let notified: string[]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths read only the stubbed members.
  const runtime = {
    parts: {
      records: {
        getLiveTerminalPaneKey: () => null,
        getTerminalHandleForPaneKey: () => null
      },
      host: { getRuntimeId: () => 'runtime-1' },
      mail: {
        notifyMessageArrived: (handle: string) => void notified.push(handle),
        notifyPeerMailReturned: () => {}
      }
    }
  } as unknown as OrcaRuntimeService

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    notified = []
  })
  afterEach(() => db.close())

  function asked(id: string, pairing = 'fp-1', threadId?: string): void {
    const conversation = db.peerMail.openHomePeerMailConversation({
      environmentId: 'env_box',
      peerFingerprint: pairing,
      localParty: 'term_asker',
      localPaneKey: null
    })
    recordPeerQuestionOut(db, {
      messageId: id,
      conversationId: conversation.conversation_id,
      environmentId: 'env_box',
      peerFingerprint: pairing,
      asker: 'term_asker',
      threadId
    })
  }

  const told = () =>
    db.inbox.getAllMessagesForHandle('term_asker').map((m) => [m.thread_id, m.body])

  const conversationId = () =>
    db.peerMail.openHomePeerMailConversation({
      environmentId: 'env_box',
      peerFingerprint: 'fp-1',
      localParty: 'term_asker',
      localPaneKey: null
    }).conversation_id
  const HONEST = 'term_b on Build Box'
  it.each([
    { senderLabel: 'orca:background-tasks', botName: 'docs', mark: 1 },
    { senderLabel: HONEST, botName: 'orca:items', mark: 1 },
    { senderLabel: HONEST, botName: 'orca-helper', mark: 0 }
  ])('marks a paired reply from $senderLabel, bot $botName, by the name', (row) => {
    const { senderLabel, botName, mark } = row
    asked('msg_q')
    const conversation = db.peerMail.getPeerMailConversation(conversationId())!
    storePeerReply(runtime, db, conversation, 'msg_reply', {
      senderLabel,
      senderKnown: true,
      sender: {
        name: null,
        computer: 'Build Box',
        bot: { id: 'bot_1', name: botName, avatar: null }
      },
      fromAddress: 'term_b',
      subject: 'Re: Question',
      body: 'Yes.',
      threadId: 'msg_q'
    })
    expect(db.inbox.getMessageById('msg_reply')?.sender_unverified).toBe(mark)
  })

  it('a late paired answer retires the notice without consuming another status reply', () => {
    asked('msg_q')
    const conversation = db.peerMail.getPeerMailConversation(conversationId())!
    const reply = {
      senderLabel: 'worker',
      fromAddress: 'term_b',
      subject: 'Re: question',
      body: 'status',
      threadId: 'msg_q',
      replyTo: 'msg_q'
    }
    storePeerReply(runtime, db, conversation, 'msg_notice', {
      ...reply,
      notice: { requestId: 'msg_q' }
    })
    storePeerReply(runtime, db, conversation, 'msg_status', reply)
    const botAnswer = { requestId: 'msg_q', view: { next: 'received' } }
    storePeerReply(runtime, db, conversation, 'msg_other', {
      ...reply,
      replyTo: 'msg_other_request',
      botAnswer
    })
    expect(db.inbox.getMessageById('msg_notice')?.read).toBe(0)
    storePeerReply(runtime, db, conversation, 'msg_answer', {
      ...reply,
      replyTo: undefined,
      botAnswer
    })
    expect(db.inbox.getMessageById('msg_notice')?.read).toBe(1)
    expect(db.inbox.getMessageById('msg_status')?.read).toBe(0)
    const result = storePeerReply(runtime, db, conversation, 'msg_result', { ...reply, botAnswer })
    expect(JSON.parse(result!.payload!).botAnswer.correction).toBeUndefined()
  })

  const open = () =>
    db.db
      .prepare('SELECT message_id FROM peer_questions_out WHERE awaiting = 1 ORDER BY rowid')
      .all()
      .map((row) => row.message_id)

  it("settles the oldest open question of its thread for an older Orca's reply, once per reply", () => {
    asked('msg_q1', 'fp-1', 'thread_1')
    asked('msg_q2', 'fp-1', 'thread_1')
    asked('msg_q3', 'fp-1', 'thread_1')
    const reply = {
      senderLabel: 'term_b on Build Box',
      fromAddress: 'term_b',
      subject: 'Re: Question',
      body: 'Yes.',
      threadId: 'thread_1'
    }
    const conversation = db.peerMail.getPeerMailConversation(conversationId())!
    storePeerReply(runtime, db, conversation, 'msg_r1', reply)
    // Pulled again after a crash before its acknowledgment.
    storePeerReply(runtime, db, conversation, 'msg_r1', reply)
    expect(open()).toEqual(['msg_q2', 'msg_q3'])

    storePeerReply(runtime, db, conversation, 'msg_r2', reply)
    expect(open()).toEqual(['msg_q3'])
  })

  it('on a re-pair, tells only the questions sent under the older pairing', () => {
    asked('msg_before', 'fp-1')
    asked('msg_after', 'fp-2')
    tellUnpairedPeerQuestions(runtime, db, {
      environmentId: 'env_box',
      server: {
        environmentId: 'env_box',
        name: 'Build Box',
        peerFingerprint: 'host',
        homePeerFingerprint: 'fp-2',
        pairingRevision: 2
      }
    })

    expect(told().map(([thread]) => thread)).toEqual(['msg_before'])
  })
})
