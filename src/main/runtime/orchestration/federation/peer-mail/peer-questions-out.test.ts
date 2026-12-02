import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  recordPeerQuestionOut,
  settlePeerQuestionsOut,
  tellUnpairedPeerQuestions
} from './peer-questions-out'
import { storePeerReply } from './peer-reply-store'
import {
  botRequestOfMail,
  hasOpenBotRequestDelegation,
  linkBotRequestDelegation,
  recoverLocalBotRequestDelegations
} from '../../db/bot-requests/bot-request-delegations'
import { deliverTrackedPeerBotRequest, retryPeerBotDeliveries } from './peer-bot-request-delivery'
import { OrchestrationError } from '../../orchestration-error'

const REMOVED = "Build Box was removed from this Orca's paired servers."

describe('questions asked of an agent on a paired computer', () => {
  let db: OrchestrationDb
  let notified: string[]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths read only the stubbed members.
  const runtime = {
    getLiveTerminalPaneKey: () => null,
    getTerminalHandleForPaneKey: () => null,
    notifyMessageArrived: (handle: string) => void notified.push(handle),
    notifyPeerMailReturned: () => {}
  } as unknown as OrcaRuntimeService

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    notified = []
  })
  afterEach(() => db.close())

  function asked(id: string, pairing = 'fp-1', threadId?: string): void {
    const conversation = db.openHomePeerMailConversation({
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

  function unpair(): void {
    tellUnpairedPeerQuestions(runtime, db, {
      environmentId: 'env_box',
      serverName: 'Build Box',
      reason: REMOVED
    })
  }

  const told = () => db.getAllMessagesForHandle('term_asker').map((m) => [m.thread_id, m.body])

  it('tells the asker once when that computer is removed', () => {
    asked('msg_q')
    unpair()
    unpair()

    expect(told()).toEqual([
      [
        'msg_q',
        `${REMOVED} Your question msg_q there will not be answered. Decide without it, or ask again.`
      ]
    ])
    expect(notified).toEqual(['term_asker'])
  })

  it('tells nothing for a question whose answer or notice came back', () => {
    asked('msg_answered')
    asked('msg_old_peer', 'fp-1', 'thread_1')
    const conversation = db.openHomePeerMailConversation({
      environmentId: 'env_box',
      peerFingerprint: 'fp-1',
      localParty: 'term_asker',
      localPaneKey: null
    }).conversation_id
    settlePeerQuestionsOut(db, conversation, {
      notice: { requestId: 'msg_answered' },
      threadId: null
    })
    // An older paired Orca names no request: its reply settles the question's thread.
    settlePeerQuestionsOut(db, conversation, { threadId: 'thread_1' })
    unpair()

    expect(told()).toEqual([])
  })

  const conversationId = () =>
    db.openHomePeerMailConversation({
      environmentId: 'env_box',
      peerFingerprint: 'fp-1',
      localParty: 'term_asker',
      localPaneKey: null
    }).conversation_id
  const open = () =>
    db.db
      .prepare('SELECT message_id FROM peer_questions_out WHERE awaiting = 1 ORDER BY rowid')
      .all()
      .map((row) => row.message_id)

  it('settles no question for a reply to a handoff in its thread', () => {
    asked('msg_q', 'fp-1', 'thread_1')
    settlePeerQuestionsOut(db, conversationId(), { replyTo: 'msg_handoff', threadId: 'thread_1' })

    expect(open()).toEqual(['msg_q'])
  })

  function parentRequest(): string {
    const admission = db.admitBotRequest({
      rootKey: 'root',
      fromBotId: 'asker',
      toBotId: 'helper',
      purpose: 'handoff',
      depth: 1,
      record: '{}',
      message: {
        from: 'term_upstream',
        to: 'term_asker',
        subject: 'Original handoff',
        type: 'handoff'
      }
    })
    if (admission.kind !== 'sent') {
      throw new Error('Expected new parent request')
    }
    return admission.message.id
  }

  it('releases a delegated bot request from its paired conversation and exact child id', () => {
    const route = db.getPeerMailConversation(conversationId())!
    const parent = parentRequest()
    linkBotRequestDelegation(
      db,
      'msg_child',
      { id: parent, taker: 'terminal:term_asker' },
      {
        conversationId: route.conversation_id
      }
    )
    const reply = {
      senderLabel: 'term_b on Build Box',
      fromAddress: 'term_b',
      subject: 'Re: Handoff',
      body: 'Done',
      threadId: 'shared_thread'
    }
    storePeerReply(runtime, db, route, 'msg_unrelated', { ...reply, replyTo: 'msg_other' })
    expect(hasOpenBotRequestDelegation(db, parent)).toBe(true)

    storePeerReply(runtime, db, route, 'msg_return', { ...reply, replyTo: 'msg_child' })
    expect(hasOpenBotRequestDelegation(db, parent)).toBe(false)
    expect(botRequestOfMail(db, 'msg_return')).toBe(parent)
    expect(
      db.db.prepare('SELECT awaiting FROM bot_requests WHERE message_id = ?').get(parent)
    ).toEqual({ awaiting: 1 })

    db.recordBotAnswer(parent)
    storePeerReply(runtime, db, route, 'msg_late', { ...reply, replyTo: 'msg_child' })
    expect(botRequestOfMail(db, 'msg_return')).toBe(parent)
    expect(botRequestOfMail(db, 'msg_late')).toBe(parent)
  })

  function pendingHandoff() {
    const route = db.getPeerMailConversation(conversationId())!
    const parent = parentRequest()
    const message = {
      id: 'msg_child',
      to: 'bot:Helper',
      senderLabel: 'Asker',
      subject: 'Handoff',
      type: 'handoff' as const,
      sender: { name: 'Asker', computer: 'Home' }
    }
    linkBotRequestDelegation(
      db,
      message.id,
      { id: parent, taker: 'terminal:term_asker' },
      {
        conversationId: route.conversation_id,
        delivery: JSON.stringify(message),
        retryAt: 0
      }
    )
    return { parent, route, message }
  }

  const server = { environmentId: 'env_box', peerFingerprint: 'fp-1', name: 'Build Box' }

  it.each([
    ['bot admission', { message: { id: 'msg_child', to: 'bot:Helper' }, botRequest: true }, true],
    ['an older acknowledgment', { message: { id: 'msg_child', to: 'bot:Helper' } }, true],
    [
      'ordinary mail admission',
      { message: { id: 'msg_child', to: 'term_peer' }, botRequest: false },
      false
    ]
  ] as const)(
    'retries the same child after a lost acknowledgment and handles %s',
    async (_label, acknowledgment, held) => {
      const { parent, route, message } = pendingHandoff()
      const call = vi
        .fn()
        .mockRejectedValueOnce(new OrchestrationError('runtime_timeout', 'Acknowledgment lost'))
        .mockResolvedValueOnce(acknowledgment)
      const sender = { callOrchestrationWorkerServer: call }

      await expect(
        deliverTrackedPeerBotRequest(sender, db, server, route, message)
      ).rejects.toThrow('Acknowledgment lost')
      expect(hasOpenBotRequestDelegation(db, parent)).toBe(true)
      await retryPeerBotDeliveries(sender, db, server)
      expect(call.mock.calls[1]?.slice(0, 5)).toEqual(call.mock.calls[0]?.slice(0, 5))
      expect(
        db.db
          .prepare('SELECT delivery FROM bot_request_delegations WHERE child_id = ?')
          .get(message.id)
      ).toEqual({ delivery: null })
      expect(hasOpenBotRequestDelegation(db, parent)).toBe(held)
    }
  )

  it.each(['resetAll', 'resetMessages'] as const)(
    'fences a claimed retry when %s removes its parent before transport sends',
    async (reset) => {
      const { parent } = pendingHandoff()
      let sent = 0
      const call = vi.fn<
        Parameters<typeof deliverTrackedPeerBotRequest>[0]['callOrchestrationWorkerServer']
      >(async (_server, _method, _params, _timeout, _envelope, options) => {
        const connection = null as never
        const sendGuard = await options?.prepareGuard?.(connection)
        db[reset]()
        sendGuard?.()
        sent += 1
        return { botRequest: true }
      })
      await retryPeerBotDeliveries({ callOrchestrationWorkerServer: call }, db, server)
      await retryPeerBotDeliveries({ callOrchestrationWorkerServer: call }, db, server)
      expect(sent).toBe(0)
      expect(call).toHaveBeenCalledTimes(1)
      expect(hasOpenBotRequestDelegation(db, parent)).toBe(false)
    }
  )

  it('recovers exact return attribution when an older build stored the outcome and reply', () => {
    const parent = parentRequest()
    const child = parentRequest()
    linkBotRequestDelegation(db, child, { id: parent, taker: 'terminal:term_asker' })
    db.db
      .prepare("INSERT INTO bot_request_outcomes (message_id, outcome) VALUES (?, 'answered')")
      .run(child)
    const mail = {
      from: 'term_helper',
      to: 'term_asker',
      subject: 'Re: Handoff',
      threadId: 'shared_thread',
      replyTo: child
    }
    const unrelated = db.insertMessage(mail)
    const reply = db.insertMessage({
      ...mail,
      payload: JSON.stringify({ requestId: child, botAnswer: { next: 'Pass it on' } })
    })
    db.markAsRead([reply.id], { kind: 'orca' })

    recoverLocalBotRequestDelegations(db)

    expect(hasOpenBotRequestDelegation(db, parent)).toBe(false)
    expect(botRequestOfMail(db, reply.id)).toBe(parent)
    expect(botRequestOfMail(db, unrelated.id)).toBeNull()
  })

  it('releases the parent after a confirmed remote item refusal', async () => {
    const { parent, route, message } = pendingHandoff()
    const refusal = new OrchestrationError('not_found', 'No item 9 on this computer.', {
      effectsApplied: false
    })
    const call = vi.fn().mockRejectedValue(refusal)
    const sender = { callOrchestrationWorkerServer: call }
    await expect(
      deliverTrackedPeerBotRequest(sender, db, server, route, { ...message, item: '9' })
    ).rejects.toBe(refusal)
    await retryPeerBotDeliveries(sender, db, server)
    expect(call).toHaveBeenCalledTimes(1)
    expect(hasOpenBotRequestDelegation(db, parent)).toBe(false)
  })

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
    const conversation = db.getPeerMailConversation(conversationId())!
    storePeerReply(runtime, db, conversation, 'msg_r1', reply)
    // Pulled again after a crash before its acknowledgment.
    storePeerReply(runtime, db, conversation, 'msg_r1', reply)
    expect(open()).toEqual(['msg_q2', 'msg_q3'])

    storePeerReply(runtime, db, conversation, 'msg_r2', reply)
    expect(open()).toEqual(['msg_q3'])
  })

  it("never says a question won't be answered after an older Orca's reply in its thread", () => {
    asked('msg_q1', 'fp-1', 'thread_1')
    asked('msg_q2', 'fp-1', 'thread_1')
    asked('msg_other', 'fp-1', 'thread_2')
    const conversation = db.getPeerMailConversation(conversationId())!
    storePeerReply(runtime, db, conversation, 'msg_r1', {
      senderLabel: 'term_b on Build Box',
      fromAddress: 'term_b',
      subject: 'Re: Question',
      body: 'Both: yes.',
      threadId: 'thread_1'
    })
    unpair()

    expect(
      told()
        .filter(([, body]) => body?.startsWith(REMOVED))
        .sort()
    ).toEqual([
      [
        'thread_1',
        `${REMOVED} Your question msg_q2 there may already be answered. Check the replies in this thread, or ask again.`
      ],
      [
        'thread_2',
        `${REMOVED} Your question msg_other there will not be answered. Decide without it, or ask again.`
      ]
    ])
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
