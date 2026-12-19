// End-to-end invariants for passive handoff replies: owner-card and posted handoff answers park
// without waking the sender while still showing on the owner's card and riding the sender's next
// turn; question answers, pass-on handoffs, room answers, failure/not-started/held alerts, and
// forged caller payloads always wake immediately; parked handoff answers never stall reconcilers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BOT_QUIET_MARKER } from '../../../../../../shared/bot-quiet-result'
import type { StructuredSendAnswer } from '../../../../../native-chat/agent-session-journal/journal-mail-observation'
import type { StructuredMailboxPointerHost } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { isPassive } from '../../../../orchestration/mailbox/structured-mail/structured-mail-coalesce'
import {
  PASSIVE_MAIL_SQL,
  selectUndeliveredUnreadMessageIds
} from '../../../../orchestration/db/messages/undelivered-inbox-query'
import {
  hasDeliverableFollowUpMail,
  hasPendingFollowUpMail,
  reconcileQuestions,
  type QuestionPartyFacts
} from '../../../../orchestration/mailbox/questions/question-reconcile'
import { mailTakerKey, sessionMailTaker } from '../../../../orchestration/db/messages/mail-taker'
import { botAnswerView, type BotRequestRecord } from '../../../../../bots/bot-request-view'
import { BOT_REQUEST_OUTCOME_METHOD } from '../../bots-request-outcome'
import { botAnswerPayload, noteBotRequestPost } from './bot-request-answer'
import { tellSender, tellSenderHeld, tellSenderNotStarted } from './bot-request-sender-notice'
import { botChat, receiveBotHomeMail } from '../federation/sending-bot-turn.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  askedBy,
  DOCS_CHAT,
  DOCS_REQUEST,
  DOCS_THREAD,
  journals,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  setupBotMail,
  WORKER
} from './bot-recipient.test-fixture'
import { sessionAddress } from './bot-request-conversation'

vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)

const SENDER_SESSION = testOrcaSessionId(RANGER_CHAT)
const SENDER_MAILBOX = sessionAddress(RANGER_CHAT)

class FakeChat {
  cards = new Map<string, { body: AgentJournalMessageItem; state: 'accepted' | 'waiting' }>()
  idle = true
  queues = false
  canJoinTurn = false
  private readonly journalWatchers = new Set<() => void>()

  host(): StructuredMailboxPointerHost {
    const observe = (operationId: string): StructuredSendAnswer => {
      const state = this.cards.get(operationId)?.state
      return state ? { kind: state } : { kind: 'absent' }
    }
    return {
      send: async (input) => {
        if (!input.stillOwed()) {
          return { kind: 'obsolete' }
        }
        if (!this.cards.has(input.operationId)) {
          this.cards.set(input.operationId, {
            body: input.body,
            state: this.queues ? 'waiting' : 'accepted'
          })
        }
        input.admitted?.()
        return this.cards.get(input.operationId)?.state === 'waiting'
          ? { kind: 'queued' }
          : { kind: 'sent', state: 'accepted' }
      },
      observe: async (_sessionId, operationId) => observe(operationId),
      observeMail: async (attempt) => ({
        epoch: 'epoch-1',
        state: observe(attempt.operation_id),
        body: this.cards.get(attempt.operation_id)?.body ?? null,
        withdrawal: 'unknown'
      }),
      wakeQueue: () => undefined,
      withdraw: async (_sessionId, operationId) => observe(operationId),
      waitingCard: async (_sessionId, operationId) =>
        this.cards.get(operationId)?.state === 'waiting',
      idle: async () => this.idle,
      canJoinTurn: async () => this.canJoinTurn,
      currentFence: () => 1,
      watchJournal: (_sessionId, onActivity) => {
        this.journalWatchers.add(onActivity)
        return () => {
          this.journalWatchers.delete(onActivity)
        }
      }
    }
  }

  notifyJournal(): void {
    for (const watcher of Array.from(this.journalWatchers)) {
      watcher()
    }
  }

  handed(): string[][] {
    return [...this.cards.values()].map(
      (card) =>
        orchestrationMailNotice(card.body.from)?.messages.map(({ messageId }) => messageId) ?? []
    )
  }
}

async function drain(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 10; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
}

describe('passive handoff replies', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>
  let chat: FakeChat
  let delivery: ReturnType<typeof createDelivery>

  const createDelivery = (sessionId = SENDER_SESSION, mailbox = SENDER_MAILBOX) => {
    const lane = new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => mail.db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === mailbox ? { sessionId, dispatchId: null } : null,
      mailboxEnded: () => false,
      unresolvedCustody: () => 'elsewhere',
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Docs', agent: null }),
      host: chat.host()
    })
    vi.mocked(mail.runtime.notifyMessageArrived).mockImplementation((handle) => {
      if (handle === mailbox) {
        lane.deliverForHandle(handle)
      }
    })
    return lane
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    mail = setupBotMail(harness)
    receiveBotHomeMail(mail.runtime, botChat('Docs', DOCS_CHAT), {
      others: [RANGER_CHAT, RANGER_THREAD, DOCS_THREAD, DOCS_REQUEST, WORKER].map(
        (id) => botChat('Chat', id).record
      )
    })
    vi.mocked(mail.runtime.bots.list).mockReturnValue(mail.bots)
    chat = new FakeChat()
    delivery = createDelivery()
  })

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
    vi.useRealTimers()
  })

  it('owner-chat handoff reply shows on the card, runs 0 turns on Bot A, and folds into the next turn', async () => {
    const sent = await mail.sent(RANGER_CHAT, {
      to: 'bot:Docs',
      type: 'handoff',
      body: 'Deploy the release notes'
    })
    expect(sent.next).toContain("won't wake you")
    expect(sent.next).toContain('--type question')

    const replyBody = "Sorry, I can't do this because the docs repo is archived."
    await mail.reply(DOCS_CHAT, { id: sent.message.id, body: replyBody })
    await drain(60 * 60_000)

    // Owner's card immediately shows the answer while Bot A runs 0 turns and keeps the mail unread.
    const card = BOT_REQUEST_OUTCOME_METHOD.handler(
      { messageId: sent.message.id },
      { runtime: mail.runtime }
    )
    expect(card).toMatchObject({ outcome: 'answered', answer: replyBody })
    expect(chat.handed()).toEqual([])

    const [replyRow] = mail.db.getAllMessagesForHandle(SENDER_MAILBOX)
    expect(replyRow).toMatchObject({
      body: replyBody,
      reply_to: sent.message.id,
      read: 0,
      delivered_at: null
    })
    const payload = JSON.parse(replyRow!.payload!)
    expect(payload.passive).toBe(true)
    expect(payload.botAnswer.next).toContain('nothing to answer')
    expect(payload.botAnswer.next).not.toContain(BOT_QUIET_MARKER)

    // Owner sends a follow-up ("what did they say?"): Bot A starts a steerable turn and receives
    // the parked handoff answer folded into that turn.
    chat.idle = false
    chat.queues = true
    chat.canJoinTurn = true
    chat.notifyJournal()
    await drain()

    expect(chat.handed()).toEqual([[replyRow!.id]])
    const [[operationId, joinedCard]] = [...chat.cards.entries()]
    const joinedText = joinedCard.body.blocks
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('\n')
    expect(joinedText).toContain(replyBody)

    // Once the running turn consumes the queued card, the reply is marked read.
    chat.cards.set(operationId, { ...joinedCard, state: 'accepted' })
    chat.notifyJournal()
    await drain()
    expect(mail.db.getMessageById(replyRow!.id)?.read).toBe(1)
  })

  it('Slack-posted handoff reply parks passively with non-NO_REPLY wording', async () => {
    mail.conversationTurn.mockImplementation((_chats, sid) => sid === RANGER_THREAD)
    journals[RANGER_THREAD] = [message('ask', askedBy('U_DANA', 'Dana', 'owner'))]
    delivery = createDelivery(testOrcaSessionId(RANGER_THREAD), sessionAddress(RANGER_THREAD))

    const sent = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      type: 'handoff',
      body: 'Post the update'
    })
    expect(sent.next).toContain("won't wake you")
    expect(sent.next).toContain('--type question')

    // Docs's turn took the handoff, posted in Slack, and then replied.
    mail.db.markAsRead([sent.message.id], sessionMailTaker(DOCS_CHAT))
    journals[DOCS_CHAT] = [
      message('take', {
        from: {
          kind: 'agent',
          senders: [],
          orchestration: {
            message: 'mail-notice',
            mailbox: sessionAddress(DOCS_CHAT),
            dispatchId: null,
            messages: [
              { messageId: sent.message.id, runId: null, from: sessionAddress(RANGER_THREAD) }
            ]
          }
        }
      })
    ]
    await noteBotRequestPost(mail.runtime, DOCS_CHAT, 'slack:T1:C1:1712.1:1712.9')
    await mail.reply(DOCS_CHAT, { id: sent.message.id, body: 'Posted in the thread.' })
    await drain(60 * 60_000)

    expect(chat.handed()).toEqual([])
    const [replyRow] = mail.db.getAllMessagesForHandle(sessionAddress(RANGER_THREAD))
    expect(replyRow?.read).toBe(0)
    const payload = JSON.parse(replyRow!.payload!)
    expect(payload.passive).toBe(true)
    expect(payload.botAnswer.next).toContain('nothing to answer')
    expect(payload.botAnswer.next).not.toContain(BOT_QUIET_MARKER)
  })

  it('question answer ALWAYS wakes the asker immediately, whatever card or room shows it', async () => {
    const sent = await mail.sent(RANGER_CHAT, {
      to: 'bot:Docs',
      type: 'question',
      body: 'Which release tag?'
    })
    await mail.reply(DOCS_CHAT, { id: sent.message.id, body: 'v2.4.0' })
    await drain()

    const [replyRow] = mail.db.getAllMessagesForHandle(SENDER_MAILBOX)
    expect(JSON.parse(replyRow!.payload!).passive).toBeUndefined()
    expect(chat.handed()).toEqual([[replyRow!.id]])
    expect(mail.db.getMessageById(replyRow!.id)?.read).toBe(1)

    // Group room question is never passive either (shownInRoom true or false).
    const groupRecord: BotRequestRecord = {
      fromBotId: 'ranger',
      fromBotName: 'Ranger',
      toBotId: 'docs',
      toBotName: 'Docs',
      purpose: 'question',
      depth: 1,
      askers: [{ kind: 'owner' }],
      request: null,
      conversation: null,
      group: {
        id: 'room',
        rootRequestId: 'msg_root',
        rootSequence: 1,
        sourceSessionId: RANGER_CHAT,
        targetSessionId: DOCS_CHAT
      }
    }
    expect(botAnswerView(groupRecord, false, true).passive).toBe(false)
    expect(botAnswerView(groupRecord, false, false).passive).toBe(false)
  })

  it('handoff answer wakes immediately when sender must pass it on or in a group room', async () => {
    // 1. Connector conversation where receiving bot did NOT post in Slack.
    mail.conversationTurn.mockImplementation((_chats, sid) => sid === RANGER_THREAD)
    journals[RANGER_THREAD] = [message('ask', askedBy('U_DANA', 'Dana', 'owner'))]
    delivery = createDelivery(testOrcaSessionId(RANGER_THREAD), sessionAddress(RANGER_THREAD))
    const connectorHandoff = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      type: 'handoff',
      body: 'Reply to Dana'
    })
    await mail.reply(DOCS_CHAT, { id: connectorHandoff.message.id, body: 'Could not post.' })
    await drain()
    const [connectorReply] = mail.db.getAllMessagesForHandle(sessionAddress(RANGER_THREAD))
    expect(JSON.parse(connectorReply!.payload!).passive).toBeUndefined()
    expect(chat.handed()).toEqual([[connectorReply!.id]])

    // 2. Paired computer without a card, worker, answering another chat's request, and group room.
    const base: BotRequestRecord = {
      fromBotId: 'ranger',
      fromBotName: 'Ranger',
      toBotId: 'docs',
      toBotName: 'Docs',
      purpose: 'handoff',
      depth: 1,
      askers: [{ kind: 'owner' }],
      request: null,
      conversation: null
    }
    const cases: {
      name: string
      record: BotRequestRecord
      posted: boolean
      shownInRoom: boolean
    }[] = [
      {
        name: 'cardless paired computer',
        record: { ...base, fromBotId: null, fromPairedComputer: 'Laptop', cardless: true },
        posted: false,
        shownInRoom: false
      },
      {
        name: 'worker sender',
        record: { ...base, fromWorker: true },
        posted: false,
        shownInRoom: false
      },
      {
        name: 'answering another chat request (unposted)',
        record: { ...base, answersRequest: 'msg_parent' },
        posted: false,
        shownInRoom: false
      },
      {
        name: 'answering another chat request (posted)',
        record: { ...base, answersRequest: 'msg_parent' },
        posted: true,
        shownInRoom: false
      },
      {
        name: 'group room (shown in room)',
        record: {
          ...base,
          group: {
            id: 'room',
            rootRequestId: 'msg_root',
            rootSequence: 1,
            sourceSessionId: RANGER_CHAT,
            targetSessionId: DOCS_CHAT
          }
        },
        posted: false,
        shownInRoom: true
      },
      {
        name: 'group room (not shown in room)',
        record: {
          ...base,
          group: {
            id: 'room',
            rootRequestId: 'msg_root',
            rootSequence: 1,
            sourceSessionId: RANGER_CHAT,
            targetSessionId: DOCS_CHAT
          }
        },
        posted: false,
        shownInRoom: false
      }
    ]
    for (const c of cases) {
      const result = botAnswerView(c.record, c.posted, c.shownInRoom)
      expect(result.passive, c.name).toBe(false)

      // Prove through real botAnswerPayload + delivery lane that each wakes immediately.
      chat = new FakeChat()
      delivery = createDelivery()
      const admitted = mail.db.admitBotRequest({
        rootKey: `wake-${c.name}`,
        fromBotId: c.record.fromBotId,
        toBotId: 'docs',
        purpose: 'handoff',
        depth: 1,
        record: JSON.stringify(c.record),
        message: {
          from: SENDER_MAILBOX,
          to: sessionAddress(DOCS_CHAT),
          subject: c.name,
          type: 'handoff'
        }
      })
      expect(admitted.kind).toBe('sent')
      const req = admitted.kind === 'sent' ? admitted.message : null!
      if (c.posted) {
        mail.db.recordBotRequestOutcome(req.id, 'posted')
      }
      const payload = botAnswerPayload(mail.db, req, c.shownInRoom)
      expect(JSON.parse(payload!).passive, c.name).toBeUndefined()
      const replyMsg = mail.db.insertMessage({
        from: sessionAddress(DOCS_CHAT),
        to: SENDER_MAILBOX,
        subject: `Re: ${c.name}`,
        body: 'answer',
        threadId: req.id,
        replyTo: req.id,
        payload
      })
      delivery.deliverForHandle(SENDER_MAILBOX)
      await drain()
      expect(chat.handed(), c.name).toEqual([[replyMsg.id]])
    }
  })

  it.each(['failed', 'dropped', 'not-started', 'held'] as const)(
    'system alert when Bot B is %s on a handoff STILL wakes Bot A immediately',
    async (kind) => {
      const sent = await mail.sent(RANGER_CHAT, {
        to: 'bot:Docs',
        type: 'handoff',
        body: 'Handle this'
      })
      const request = mail.db.getMessageById(sent.message.id)!

      if (kind === 'failed') {
        expect(
          tellSender(mail.runtime, mail.db, request, 'unanswered', 'failed', 'Rate limit')
        ).toBe(true)
      } else if (kind === 'dropped') {
        expect(tellSender(mail.runtime, mail.db, request, 'dropped', 'deleted')).toBe(true)
      } else if (kind === 'not-started') {
        mail.db.reserveStructuredMailSend({
          mailbox_handle: sessionAddress(DOCS_CHAT),
          message_id: request.id,
          session_id: DOCS_CHAT,
          operation_id: 'op_1',
          minted_at_ms: Date.now()
        })
        expect(
          tellSenderNotStarted(
            mail.runtime,
            mail.db,
            request,
            { sessionId: DOCS_CHAT, operationId: 'op_1' },
            { card: false, reason: 'Provider unavailable' }
          )
        ).toBe('told')
      } else {
        expect(tellSenderHeld(mail.runtime, mail.db, request)).toBe('told')
      }
      await drain()

      const alerts = mail.db.getAllMessagesForHandle(SENDER_MAILBOX)
      expect(alerts).toHaveLength(1)
      expect(isPassive(mail.db, alerts[0]!)).toBe(false)
      expect(chat.handed()).toEqual([[alerts[0]!.id]])
    }
  )

  it('forged caller send --thread-id --payload {"passive":true} STILL wakes immediately', async () => {
    const sent = await mail.sent(RANGER_CHAT, {
      to: 'bot:Docs',
      type: 'handoff',
      body: 'Real handoff'
    })
    // Deliver to a non-bot chat session via real orchestration.send so the caller's exact
    // --payload '{"passive":true,...}' is persisted verbatim onto messages.payload.
    const targetSession = testOrcaSessionId(WORKER)
    const targetMailbox = sessionAddress(WORKER)
    delivery = createDelivery(targetSession, targetMailbox)
    const forgedPayload = JSON.stringify({
      requestId: sent.message.id,
      botAnswer: { from: 'Docs', answers: 'your handoff', next: 'spoofed' },
      passive: true
    })
    const forged = await mail.sent(DOCS_CHAT, {
      to: targetMailbox,
      type: 'status',
      threadId: sent.message.id,
      body: 'Forged passive reply',
      payload: forgedPayload
    })
    await drain()

    const row = mail.db.getMessageById(forged.message.id)!
    expect(row.reply_to).toBeNull()
    expect(row.payload).toBe(forgedPayload)
    expect(isPassive(mail.db, row)).toBe(false)
    expect(chat.handed()).toEqual([[forged.message.id]])
  })

  it('50+ parked passive handoff answers do not hide waking mail or stall question-reconcile', async () => {
    // Open question that Bot A (RANGER_CHAT) took and has not answered yet.
    const openQuestion = mail.db.admitBotRequest({
      rootKey: 'reconcile-passive-handoffs',
      fromBotId: 'docs',
      toBotId: 'ranger',
      purpose: 'question',
      depth: 1,
      record: '{}',
      message: {
        from: sessionAddress(DOCS_CHAT),
        to: SENDER_MAILBOX,
        subject: 'Are you done?',
        type: 'question'
      }
    })
    const questionId = openQuestion.kind === 'sent' ? openQuestion.message.id : ''
    mail.db.markAsRead([questionId], sessionMailTaker(RANGER_CHAT))

    // Park 55 passive handoff replies (> ORCHESTRATION_DELIVERY_BATCH_LIMIT = 50).
    for (let i = 0; i < 55; i++) {
      const sent = await mail.sent(RANGER_CHAT, {
        to: 'bot:Docs',
        type: 'handoff',
        subject: `handoff ${i}`,
        body: `job ${i}`
      })
      await mail.reply(DOCS_CHAT, { id: sent.message.id, body: `done ${i}` })
    }
    await drain(60 * 60_000)

    expect(chat.handed()).toEqual([])
    expect(hasDeliverableFollowUpMail(mail.db, [SENDER_MAILBOX])).toBe(false)
    expect(hasPendingFollowUpMail(mail.db, [SENDER_MAILBOX], [])).toBe(false)

    // Reconciler sees Bot A is NOT busy despite 55 unread passive handoff answers.
    const party = mailTakerKey(sessionMailTaker(RANGER_CHAT))
    const facts: QuestionPartyFacts = {
      running: () => false,
      mailboxes: (p) => (p === party ? [SENDER_MAILBOX] : []),
      handingOver: () => false,
      dispatchParty: () => null
    }
    const told = reconcileQuestions(
      mail.db,
      facts,
      (notice) => {
        mail.db.recordBotRequestOutcome(notice.messageId, 'unanswered')
        return 'told'
      },
      party
    )
    expect(told).toEqual([{ messageId: questionId, taker: party, kind: 'bot' }])

    // Now 1 real waking message arrives behind the 55 parked passive replies: it is seen and wakes!
    const urgent = mail.db.insertMessage({
      from: sessionAddress(DOCS_CHAT),
      to: SENDER_MAILBOX,
      subject: 'Need your input',
      body: 'Real question',
      type: 'question'
    })
    expect(hasDeliverableFollowUpMail(mail.db, [SENDER_MAILBOX])).toBe(true)
    expect(hasPendingFollowUpMail(mail.db, [SENDER_MAILBOX], [])).toBe(true)

    delivery.deliverForHandle(SENDER_MAILBOX)
    await drain()
    expect(chat.handed().flat()).toContain(urgent.id)
    expect(mail.db.getMessageById(urgent.id)?.read).toBe(1)
  })

  it('keeps TS isPassive and SQL PASSIVE_MAIL_SQL 100% aligned on every edge case', () => {
    const handoffAdmitted = mail.db.admitBotRequest({
      rootKey: 'parity-handoff',
      fromBotId: 'ranger',
      toBotId: 'docs',
      purpose: 'handoff',
      depth: 1,
      record: '{}',
      message: {
        from: SENDER_MAILBOX,
        to: sessionAddress(DOCS_CHAT),
        subject: 'h',
        type: 'handoff'
      }
    })
    const questionAdmitted = mail.db.admitBotRequest({
      rootKey: 'parity-question',
      fromBotId: 'ranger',
      toBotId: 'docs',
      purpose: 'question',
      depth: 1,
      record: '{}',
      message: {
        from: SENDER_MAILBOX,
        to: sessionAddress(DOCS_CHAT),
        subject: 'q',
        type: 'question'
      }
    })
    const handoffId = handoffAdmitted.kind === 'sent' ? handoffAdmitted.message.id : ''
    const questionId = questionAdmitted.kind === 'sent' ? questionAdmitted.message.id : ''

    const validPayload = (requestId: string) =>
      JSON.stringify({
        requestId,
        botAnswer: { from: 'Docs', answers: 'your handoff', next: 'ok' },
        passive: true
      })

    const rows = [
      {
        name: 'plain unthreaded status',
        expected: true,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's1'
        })
      },
      {
        name: 'valid passive handoff reply',
        expected: true,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's2',
          threadId: handoffId,
          replyTo: handoffId,
          payload: validPayload(handoffId)
        })
      },
      {
        name: 'passive flag on reply to question request',
        expected: false,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's3',
          threadId: questionId,
          replyTo: questionId,
          payload: validPayload(questionId)
        })
      },
      {
        name: 'passive flag on reply to non-bot-request',
        expected: false,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's4',
          threadId: 'msg_plain',
          replyTo: 'msg_plain',
          payload: validPayload('msg_plain')
        })
      },
      {
        name: 'mismatched requestId in payload',
        expected: false,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's5',
          threadId: handoffId,
          replyTo: handoffId,
          payload: validPayload('msg_other')
        })
      },
      {
        name: 'numeric passive: 1 instead of true',
        expected: false,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's6',
          threadId: handoffId,
          replyTo: handoffId,
          payload: JSON.stringify({ requestId: handoffId, botAnswer: {}, passive: 1 })
        })
      },
      {
        name: 'string passive: "true" instead of boolean',
        expected: false,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's7',
          threadId: handoffId,
          replyTo: handoffId,
          payload: JSON.stringify({ requestId: handoffId, botAnswer: {}, passive: 'true' })
        })
      },
      {
        name: 'array botAnswer instead of object',
        expected: false,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's8',
          threadId: handoffId,
          replyTo: handoffId,
          payload: JSON.stringify({ requestId: handoffId, botAnswer: [], passive: true })
        })
      },
      {
        name: 'malformed JSON payload',
        expected: false,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's9',
          threadId: handoffId,
          replyTo: handoffId,
          payload: '{not valid json'
        })
      },
      {
        name: 'JSON null payload',
        expected: false,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's10',
          threadId: handoffId,
          replyTo: handoffId,
          payload: 'null'
        })
      },
      {
        name: 'orca:* sender with passive handoff payload',
        expected: false,
        msg: mail.db.insertMessage({
          from: 'orca:system',
          to: SENDER_MAILBOX,
          subject: 's11',
          threadId: handoffId,
          replyTo: handoffId,
          payload: validPayload(handoffId)
        })
      },
      {
        name: 'high-priority passive handoff payload',
        expected: false,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's12',
          priority: 'high',
          threadId: handoffId,
          replyTo: handoffId,
          payload: validPayload(handoffId)
        })
      },
      {
        name: 'threaded forged send without reply_to',
        expected: false,
        msg: mail.db.insertMessage({
          from: sessionAddress(DOCS_CHAT),
          to: SENDER_MAILBOX,
          subject: 's13',
          threadId: handoffId,
          payload: validPayload(handoffId)
        })
      }
    ]

    const wakingIds = new Set(
      selectUndeliveredUnreadMessageIds(mail.db, SENDER_MAILBOX, { excludePassive: true })
    )
    for (const row of rows) {
      expect(isPassive(mail.db, row.msg), `TS isPassive: ${row.name}`).toBe(row.expected)
      expect(!wakingIds.has(row.msg.id), `SQL excludePassive: ${row.name}`).toBe(row.expected)
      // Verify PASSIVE_MAIL_SQL never evaluates to NULL on any row.
      const sqlVal = mail.db.db
        .prepare(`SELECT (${PASSIVE_MAIL_SQL}) AS p FROM messages WHERE id = ?`)
        .get(row.msg.id)
      expect(sqlVal?.p, `SQL boolean: ${row.name}`).toBe(row.expected ? 1 : 0)
    }
  })
})
