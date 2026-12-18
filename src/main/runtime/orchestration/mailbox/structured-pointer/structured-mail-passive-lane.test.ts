// Passive plain status mail parks on an idle chat (and on a queue-only working chat), wakes at once
// with any action mail, joins a running turn via watchJournal when joinsTurn is true, and never marks
// a chat busy to question-reconcile.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import type { MessageType } from '../../db/orchestration-records'
import type { StructuredSendAnswer } from '../../../../native-chat/agent-session-journal/journal-mail-observation'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import type { StructuredMailboxPointerHost } from './structured-mailbox-pointer-host-contract'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from './structured-mailbox-pointer-host'
import {
  hasDeliverableFollowUpMail,
  hasPendingFollowUpMail,
  reconcileQuestions,
  type QuestionPartyFacts
} from '../questions/question-reconcile'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { HOST_TEST_NOW } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000011')
const MAILBOX = `orca_session_id:${SESSION}`

class PassiveTestChat {
  cards = new Map<string, { body: AgentJournalMessageItem; state: 'accepted' | 'waiting' }>()
  idle = true
  queues = false
  joinsTurn = true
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
      joinsTurn: () => this.joinsTurn,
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

function createLane(db: OrchestrationDb, chat: PassiveTestChat, mailbox = MAILBOX) {
  return new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) =>
      handle === mailbox ? { sessionId: SESSION, dispatchId: null } : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'peer', agent: null }),
    host: chat.host()
  })
}

async function drain(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  for (let turn = 0; turn < 10; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
}

describe('structured mail passive lane', () => {
  let db: OrchestrationDb
  let chat: PassiveTestChat

  const send = (subject: string, type: MessageType = 'status', body = subject) =>
    db.insertMessage({ from: 'orca_session_id:peer', to: MAILBOX, subject, body, type }).id

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    db = new OrchestrationDb(':memory:')
    chat = new PassiveTestChat()
  })

  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  it('parks passive-only plain status mail on an idle chat without starting a turn', async () => {
    const delivery = createLane(db, chat)
    const first = send('status 1')
    delivery.deliverForHandle(MAILBOX)
    await drain(60 * 60_000)
    const second = send('status 2')
    delivery.deliverForHandle(MAILBOX)
    await drain(60 * 60_000)
    // Unrelated journal activity while still idle never starts a solo turn.
    chat.notifyJournal()
    await drain(60 * 60_000)
    expect(chat.handed()).toEqual([])
    expect([first, second].map((id) => db.getMessageById(id)?.read)).toEqual([0, 0])
    expect([first, second].map((id) => db.getMessageById(id)?.delivered_at)).toEqual([null, null])
  })

  it('wakes immediately with one folded card when waking mail arrives behind parked passive mail', async () => {
    const delivery = createLane(db, chat)
    const passive1 = send('status 1')
    const passive2 = send('status 2')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])

    const question = send('need an answer', 'question')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[passive1, passive2, question]])
    expect([passive1, passive2, question].map((id) => db.getMessageById(id)?.read)).toEqual([
      1, 1, 1
    ])
  })

  it.each([
    ['question', MAILBOX, () => send('q', 'question')],
    ['handoff', MAILBOX, () => send('h', 'handoff')],
    ['worker_done', MAILBOX, () => send('done', 'worker_done')],
    ['escalation', MAILBOX, () => send('blocked', 'escalation')],
    [
      'question reply',
      MAILBOX,
      () =>
        db.insertMessage({
          from: 'orca_session_id:peer',
          to: MAILBOX,
          subject: 're: q',
          body: 'answer',
          type: 'status',
          replyTo: 'msg_q'
        }).id
    ],
    [
      'threaded status',
      MAILBOX,
      () =>
        db.insertMessage({
          from: 'orca_session_id:peer',
          to: MAILBOX,
          subject: 'thread',
          body: 'update',
          type: 'status',
          threadId: 'thread_1'
        }).id
    ],
    [
      'high-priority status',
      MAILBOX,
      () =>
        db.insertMessage({
          from: 'orca_session_id:peer',
          to: MAILBOX,
          subject: 'urgent',
          body: 'now',
          type: 'status',
          priority: 'high'
        }).id
    ],
    [
      'orca:items notice',
      MAILBOX,
      () =>
        db.insertMessage({
          from: BOT_ITEM_MAIL_SENDER,
          to: MAILBOX,
          subject: 'item changed',
          orcaAuthored: 'item-mail'
        }).id
    ],
    [
      'orca:system notice',
      MAILBOX,
      () =>
        db.insertMessage({
          from: 'orca:system',
          to: MAILBOX,
          subject: 'notice',
          body: 'info',
          type: 'status'
        }).id
    ],
    [
      'coordinator steering status on dispatch:*',
      'dispatch:ctx_steer',
      () =>
        db.insertMessage({
          from: 'orca_session_id:coordinator',
          to: 'dispatch:ctx_steer',
          subject: 'steer',
          body: 'keep going',
          type: 'status'
        }).id
    ]
  ])('waking mail (%s) starts an idle chat immediately', async (_kind, mailbox, insert) => {
    const delivery = createLane(db, chat, mailbox)
    const id = insert()
    delivery.deliverForHandle(mailbox)
    await drain()
    expect(chat.handed()).toEqual([[id]])
  })

  it('parked passive mail never marks a chat busy to question-reconcile or follow-up readers', () => {
    const admitted = db.admitBotRequest({
      rootKey: 'passive-reconcile',
      fromBotId: 'asker',
      toBotId: 'taker',
      purpose: 'question',
      depth: 1,
      record: '{}',
      message: { from: 'orca_session_id:asker', to: MAILBOX, subject: 'q', type: 'question' }
    })
    const questionId = admitted.kind === 'sent' ? admitted.message.id : ''
    db.markAsRead([questionId], { kind: 'session', sessionId: SESSION })

    send('plain status')
    expect(hasDeliverableFollowUpMail(db, [MAILBOX])).toBe(false)
    expect(hasPendingFollowUpMail(db, [MAILBOX], [])).toBe(false)

    const party = `session:${SESSION}`
    const facts: QuestionPartyFacts = {
      running: () => false,
      mailboxes: (p) => (p === party ? [MAILBOX] : []),
      handingOver: () => false,
      dispatchParty: () => null
    }
    const told = reconcileQuestions(
      db,
      facts,
      (notice) => {
        db.recordBotRequestOutcome(notice.messageId, 'unanswered')
        return 'told'
      },
      party
    )
    expect(told.map((n) => n.messageId)).toEqual([questionId])

    // Contrast: waking mail still counts as deliverable and pending follow-up mail.
    send('done', 'worker_done')
    expect(hasDeliverableFollowUpMail(db, [MAILBOX])).toBe(true)
    expect(hasPendingFollowUpMail(db, [MAILBOX], [])).toBe(true)
  })

  it('takes parked passive mail as one folded card when a turn starts with joinsTurn, and queues nothing when queue-only', async () => {
    const delivery = createLane(db, chat)
    const first = send('status 1')
    const second = send('status 2')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])

    // Queue-only agent: starting a turn or receiving passive mail while working never queues a card.
    chat.joinsTurn = false
    chat.idle = false
    chat.queues = true
    chat.notifyJournal()
    await drain()
    const third = send('status 3')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])

    // Inject-capable agent: journal activity on the running turn takes all parked passive mail in one card.
    chat.joinsTurn = true
    chat.notifyJournal()
    await drain()
    expect(chat.handed()).toEqual([[first, second, third]])
  })

  it('real host redrives parked passive mail into a user-started turn via watchJournal, and skips queueing when steering is queue', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(HOST_TEST_NOW)
    const rig = await createQueuedMessageTestRig({ sessionId: SESSION })
    let acpLane: AcpStructuredLane | undefined
    try {
      setStructuredAgentSessionHost(rig.host)
      await rig.store.setSessionTabVisibility(SESSION, true)
      const { sessions } = rig.host.collaboratorsForTests()
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      const child = sessions.get(SESSION)?.child
      const sink = providerTimelineSink(rig.providerEvents())
      if (!child?.generation || !sink) {
        throw new Error('expected attached provider')
      }
      acpLane = new AcpStructuredLane({
        sink,
        sessionId: SESSION,
        agent: 'codex',
        agentName: 'Bot',
        generation: child.generation,
        providerSessionId: 'fixture-thread',
        dialect: OPENCODE_ACP_DIALECT,
        logger: recordingStructuredAgentSessionLogger().logger,
        onInputAccepted: () => {},
        onFailed: (reason) => {
          throw new Error(reason)
        }
      })

      const delivery = new OrchestrationStructuredMailboxPointerDelivery({
        getDb: () => db,
        getMessageWaiters: () => undefined,
        resolveStructuredTarget: (handle) =>
          handle === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
        mailboxEnded: () => false,
        unresolvedCustody: () => 'elsewhere',
        getCliCommand: () => 'orca',
        senderSnapshot: () => ({ name: 'peer', agent: null }),
        host: createStructuredMailboxPointerHost()
      })

      const first = send('status 1')
      const second = send('status 2')
      await new Promise<void>((resolve) => delivery.deliverForHandle(MAILBOX, undefined, resolve))
      expect(rig.dispatch).toHaveBeenCalledTimes(0)
      expect(await rig.drafts()).toEqual([])
      expect([first, second].map((id) => db.getMessageById(id)?.read)).toEqual([0, 0])

      // Owner sends a message and starts a turn: watchJournal -> onJournalActivity folds both into it.
      const working = await rig.workingSend()
      await rig.settleAccepted(working, 'owner-msg-1')
      acpLane.apply([{ type: 'turn.open', turn: 'owner-turn', at: Date.now() }])
      await sink.written?.()
      await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
      const mailCall = rig.dispatch.mock.calls[1]![0]
      expect(
        orchestrationMailNotice(mailCall.body.from)?.messages.map(({ messageId }) => messageId)
      ).toEqual([first, second])
      await rig.settleAccepted(mailCall.clientMessageId, 'mail-msg-1')
      await eventually(() =>
        expect([first, second].map((id) => db.getMessageById(id)?.read)).toEqual([1, 1])
      )

      // Queue-only agent: passive mail while working is NOT queued as a card (would start a solo turn).
      rig.adapter.steeringMode = () => 'queue'
      const third = send('status 3')
      await new Promise<void>((resolve) => delivery.deliverForHandle(MAILBOX, undefined, resolve))
      expect(rig.dispatch).toHaveBeenCalledTimes(2)
      expect(await rig.drafts()).toEqual([])
      expect(db.getMessageById(third)?.read).toBe(0)
    } finally {
      acpLane?.dispose()
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  })
})
