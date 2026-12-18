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
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { botRequestView } from '../../../../bots/bot-request-view'
import { BOT_QUIET_MARKER } from '../../../../../shared/bot-quiet-result'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000011')
const MAILBOX = `orca_session_id:${SESSION}`

class PassiveTestChat {
  cards = new Map<string, { body: AgentJournalMessageItem; state: 'accepted' | 'waiting' }>()
  idle = true
  queues = false
  canJoinTurn = false
  waiters = new Set<{ typeFilter: string[] | undefined }>()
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

function createLane(db: OrchestrationDb, chat: PassiveTestChat, mailbox = MAILBOX) {
  return new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => chat.waiters,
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

  const send = (
    subject: string,
    type: MessageType = 'status',
    extra?: Partial<Parameters<OrchestrationDb['insertMessage']>[0]>
  ) =>
    db.insertMessage({
      from: 'orca_session_id:peer',
      to: MAILBOX,
      subject,
      body: subject,
      type,
      ...extra
    }).id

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
    ['question reply', MAILBOX, () => send('re: q', 'status', { replyTo: 'msg_q' })],
    ['threaded status', MAILBOX, () => send('thread', 'status', { threadId: 'thread_1' })],
    ['high-priority status', MAILBOX, () => send('urgent', 'status', { priority: 'high' })],
    [
      'orca:items notice',
      MAILBOX,
      () =>
        send('item changed', 'status', { from: BOT_ITEM_MAIL_SENDER, orcaAuthored: 'item-mail' })
    ],
    ['orca:system notice', MAILBOX, () => send('notice', 'status', { from: 'orca:system' })],
    [
      'coordinator steering status on dispatch:*',
      'dispatch:ctx_steer',
      () =>
        send('steer', 'status', { from: 'orca_session_id:coordinator', to: 'dispatch:ctx_steer' })
    ]
  ])('waking mail (%s) starts an idle chat immediately', async (_kind, mailbox, insert) => {
    const delivery = createLane(db, chat, mailbox)
    const id = insert()
    delivery.deliverForHandle(mailbox)
    await drain()
    expect(chat.handed()).toEqual([[id]])
  })

  const admitReadQuestion = (rootKey: string) => {
    const admitted = db.admitBotRequest({
      rootKey,
      fromBotId: 'asker',
      toBotId: 'taker',
      purpose: 'question',
      depth: 1,
      record: '{}',
      message: { from: 'orca_session_id:asker', to: MAILBOX, subject: 'q', type: 'question' }
    })
    const id = admitted.kind === 'sent' ? admitted.message.id : ''
    db.markAsRead([id], { kind: 'session', sessionId: SESSION })
    return id
  }
  const idleFacts = (party: string): QuestionPartyFacts => ({
    running: () => false,
    mailboxes: (p) => (p === party ? [MAILBOX] : []),
    handingOver: () => false,
    dispatchParty: () => null
  })
  const markUnanswered = (notice: { messageId: string }) => {
    db.recordBotRequestOutcome(notice.messageId, 'unanswered')
    return 'told' as const
  }

  it('parked passive mail never marks a chat busy to question-reconcile or follow-up readers', () => {
    const questionId = admitReadQuestion('passive-reconcile')

    send('plain status')
    expect(hasDeliverableFollowUpMail(db, [MAILBOX])).toBe(false)
    expect(hasPendingFollowUpMail(db, [MAILBOX], [])).toBe(false)

    const party = `session:${SESSION}`
    const told = reconcileQuestions(db, idleFacts(party), markUnanswered, party)
    expect(told.map((n) => n.messageId)).toEqual([questionId])

    // Contrast: waking mail still counts as deliverable and pending follow-up mail.
    send('done', 'worker_done')
    expect(hasDeliverableFollowUpMail(db, [MAILBOX])).toBe(true)
    expect(hasPendingFollowUpMail(db, [MAILBOX], [])).toBe(true)
  })

  it('sequentially parks 5 status arrivals while idle (waits + holding) and folds all 5 into 1 card on action mail or turn start', async () => {
    const delivery = createLane(db, chat)
    const firstFive: string[] = []
    for (let i = 1; i <= 5; i++) {
      firstFive.push(send(`status ${i}`))
      delivery.deliverForHandle(MAILBOX)
      await drain(60_000)
    }
    expect(chat.handed()).toEqual([])
    expect(firstFive.map((id) => db.getMessageById(id)?.read)).toEqual([0, 0, 0, 0, 0])

    // Action mail wakes immediately and folds all 5 parked status mails into 1 card.
    const action = send('need an answer', 'question')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[...firstFive, action]])

    // Second sequential burst of 5 status arrivals folds into 1 card when an owner-started turn runs.
    const nextFive: string[] = []
    for (let i = 6; i <= 10; i++) {
      nextFive.push(send(`status ${i}`))
      delivery.deliverForHandle(MAILBOX)
      await drain(60_000)
    }
    expect(chat.handed()).toHaveLength(1)

    chat.idle = false
    chat.canJoinTurn = true
    chat.notifyJournal()
    await drain()
    expect(chat.handed()).toEqual([[...firstFive, action], nextFive])
    expect(nextFive.map((id) => db.getMessageById(id)?.read)).toEqual([1, 1, 1, 1, 1])
  })

  it('parked passive mail past 50 rows never hides waking mail from question-reconcile or follow-up readers', () => {
    admitReadQuestion('passive-reconcile-overflow')

    for (let i = 0; i < 55; i++) {
      send(`parked status ${i}`)
    }
    expect(hasDeliverableFollowUpMail(db, [MAILBOX])).toBe(false)
    expect(hasPendingFollowUpMail(db, [MAILBOX], [])).toBe(false)

    // 1 waking worker_done behind 55 parked passive rows must keep the chat busy.
    const done = send('done', 'worker_done')
    expect(hasDeliverableFollowUpMail(db, [MAILBOX])).toBe(true)
    expect(hasPendingFollowUpMail(db, [MAILBOX], [])).toBe(true)

    const party = `session:${SESSION}`
    const facts = idleFacts(party)
    expect(reconcileQuestions(db, facts, markUnanswered, party)).toEqual([])

    // Swap worker_done for a reply behind the same 55 passive rows: still keeps chat busy.
    db.markAsRead([done], { kind: 'session', sessionId: SESSION })
    send('re: q', 'status', { body: 'answer', replyTo: 'msg_other' })
    expect(hasDeliverableFollowUpMail(db, [MAILBOX])).toBe(true)
    expect(hasPendingFollowUpMail(db, [MAILBOX], [])).toBe(true)
    expect(reconcileQuestions(db, facts, () => 'told', party)).toEqual([])
  })

  it('hasWakingUnread ignores unacked check batches, reserved escalations, pointer_enter_pending, legacy contracts, and excluded waiter/reserved types', async () => {
    const delivery = createLane(db, chat)
    chat.waiters.add({ typeFilter: ['question'] })
    const waitedQuestion = send('waited q', 'question')
    const passive1 = send('status 1')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])

    // 1. Unacked check batch holding a waking question.
    const heldQuestion = send('held q', 'question')
    const run = db.createRun({
      objective: 'held-check',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: SESSION
    })
    db.db
      .prepare(
        `INSERT INTO deliveries (id, run_id, mailbox_handle, consumer_generation, message_ids)
         VALUES (?, ?, ?, 1, ?)`
      )
      .run('del_held', run.id, MAILBOX, JSON.stringify([heldQuestion]))
    expect(db.getOutstandingMailboxDelivery(MAILBOX)?.messageIds).toEqual([heldQuestion])
    // 2. Reserved escalation in structured_mail_sends.
    const reservedEsc = send('reserved esc', 'escalation')
    db.reserveStructuredMailSend({
      mailbox_handle: MAILBOX,
      message_id: reservedEsc,
      session_id: SESSION,
      operation_id: 'op-esc',
      minted_at_ms: Date.now()
    })
    // 3. pointer_enter_pending > 0 waking message.
    const pendingEnter = send('pty pending', 'question')
    db.db.prepare('UPDATE messages SET pointer_enter_pending = 1 WHERE id = ?').run(pendingEnter)
    // 4. Non-current_delivery waking message.
    const legacy = send('legacy q', 'question')
    db.db
      .prepare("UPDATE messages SET delivery_contract = 'legacy_direct' WHERE id = ?")
      .run(legacy)

    const passive2 = send('status 2')
    delivery.deliverForHandle(MAILBOX)
    await drain(60_000)
    expect(chat.handed()).toEqual([])
    expect([passive1, passive2].map((id) => db.getMessageById(id)?.read)).toEqual([0, 0])

    // reservedTypes also keeps parked passive mail parked; clearing exclusions wakes with waitedQuestion.
    chat.waiters.clear()
    delivery.deliverForHandle(MAILBOX, new Set(['question']))
    await drain()
    expect(chat.handed()).toEqual([])
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[waitedQuestion, passive1, passive2]])
    // forgetSession drops parked passive state cleanly.
    const passive3 = send('status 3')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    delivery.forgetSession(SESSION)
    expect(db.getMessageById(passive3)?.read).toBe(0)
  })

  it('wakes parked passive mail when an older-sequence waking row is handed back to the mailbox', async () => {
    const delivery = createLane(db, chat)
    const older = send('helper report', 'worker_done', { to: 'orca_session_id:helper' })
    const [p1, p2] = [send('status 1'), send('status 2')]
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])

    db.db.prepare('UPDATE messages SET to_handle = ? WHERE id = ?').run(MAILBOX, older)
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[older, p1, p2]])
    expect([older, p1, p2].every((id) => db.getMessageById(id)?.delivered_at !== null)).toBe(true)
  })

  it('botRequestView omits NO_REPLY only for passive plain status and keeps it for waking status', () => {
    const rec = {
      fromBotId: 'a',
      fromBotName: 'A',
      toBotId: 'b',
      toBotName: 'B',
      purpose: 'status' as const,
      depth: 1,
      askers: [{ kind: 'owner' as const }],
      request: null,
      conversation: null
    }
    expect(botRequestView(rec, 'm1', 'orca_session_id:a', false, true).next).not.toContain(
      BOT_QUIET_MARKER
    )
    expect(botRequestView(rec, 'm2', 'orca_session_id:a', false, false).next).toContain(
      BOT_QUIET_MARKER
    )
  })

  it('takes parked passive mail as one folded card when canJoinTurn is true, and queues nothing when false', async () => {
    const delivery = createLane(db, chat)
    const first = send('status 1')
    const second = send('status 2')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])

    // Queue-only or held chat (idle=false, canJoinTurn=false): never queues a passive card.
    chat.idle = false
    chat.canJoinTurn = false
    chat.queues = true
    chat.notifyJournal()
    await drain()
    const third = send('status 3')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])

    // Joinable running turn: journal activity takes all parked passive mail in one card.
    chat.canJoinTurn = true
    chat.notifyJournal()
    await drain()
    expect(chat.handed()).toEqual([[first, second, third]])
  })

  it('real host parks passive mail behind failedTurn and behindPrompt, joins a genuinely running steerable turn, and skips queueing when steering is queue', async () => {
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

      let onBeforeSend: (() => Promise<void>) | undefined
      const delivery = new OrchestrationStructuredMailboxPointerDelivery({
        getDb: () => db,
        getMessageWaiters: () => undefined,
        resolveStructuredTarget: (handle) =>
          handle === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
        mailboxEnded: () => false,
        unresolvedCustody: () => 'elsewhere',
        getCliCommand: () => 'orca',
        reportItem: async () => {
          await onBeforeSend?.()
          onBeforeSend = undefined
          return null
        },
        senderSnapshot: () => ({ name: 'peer', agent: null }),
        host: createStructuredMailboxPointerHost()
      })

      const events = rig.providerEvents()
      const setApproval = (
        resolution:
          | { state: 'pending'; selectedOptionId: null; resolvedBy: null; resolvedAt: null }
          | { state: 'resolved'; selectedOptionId: string; resolvedBy: 'user'; resolvedAt: number }
      ) =>
        events.appendItem(
          { provider: 'codex', threadId: 'fixture-thread', turnId: 'failed-turn', ordinal: 1 },
          {
            kind: 'approval',
            title: 'Run command?',
            detail: null,
            options: [{ id: 'yes', label: 'Allow' }],
            resolution
          },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )

      // 1. Idle behind a failed turn (idle() is false because failedTurn is set, turnRunning is false).
      acpLane.apply([
        { type: 'turn.open', turn: 'failed-turn', at: Date.now() },
        {
          type: 'turn.end',
          turn: 'failed-turn',
          state: 'completed',
          outcome: 'failure',
          at: Date.now() + 1
        }
      ])
      await sink.written?.()
      const first = send('status 1')
      await new Promise<void>((resolve) => delivery.deliverForHandle(MAILBOX, undefined, resolve))
      expect(rig.dispatch).toHaveBeenCalledTimes(0)
      expect(await rig.drafts()).toEqual([])
      expect(db.getMessageById(first)?.read).toBe(0)

      // 2. Behind an actionable approval prompt (behindPrompt is true): must stay parked.
      setApproval({ state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null })
      await rig.host.flushStreamedEvents(SESSION)
      const second = send('status 2')
      await new Promise<void>((resolve) => delivery.deliverForHandle(MAILBOX, undefined, resolve))
      expect(rig.dispatch).toHaveBeenCalledTimes(0)
      expect(await rig.drafts()).toEqual([])
      expect([first, second].map((id) => db.getMessageById(id)?.read)).toEqual([0, 0])

      // 3. Clear prompt and start a genuine steerable turn: watchJournal folds both into it.
      setApproval({
        state: 'resolved',
        selectedOptionId: 'yes',
        resolvedBy: 'user',
        resolvedAt: Date.now()
      })
      await rig.host.flushStreamedEvents(SESSION)
      const working = await rig.workingSend()
      await rig.settleAccepted(working, 'owner-msg-1')
      acpLane.apply([{ type: 'turn.open', turn: 'owner-turn', at: Date.now() + 2 }])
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

      // 4. Queue-only agent: passive mail while working is NOT queued as a card (would start a solo turn).
      rig.adapter.steeringMode = () => 'queue'
      const third = send('status 3')
      await new Promise<void>((resolve) => delivery.deliverForHandle(MAILBOX, undefined, resolve))
      expect(rig.dispatch).toHaveBeenCalledTimes(2)
      expect(await rig.drafts()).toEqual([])
      expect(db.getMessageById(third)?.read).toBe(0)

      // 5. TOCTOU race: turn ends between canJoinTurn and beforeRun -> stays unread/parked, joins next turn.
      rig.adapter.steeringMode = () => 'inject'
      onBeforeSend = async () => {
        acpLane?.apply([
          {
            type: 'turn.end',
            turn: 'owner-turn',
            state: 'completed',
            outcome: 'success',
            at: Date.now() + 3
          }
        ])
        await sink.written?.()
      }
      await new Promise<void>((resolve) => delivery.deliverForHandle(MAILBOX, undefined, resolve))
      expect(rig.dispatch).toHaveBeenCalledTimes(2)
      expect(await rig.drafts()).toEqual([])
      expect(db.getMessageById(third)?.read).toBe(0)
      expect(db.getMessageById(third)?.delivered_at).toBeNull()
      expect(db.getStructuredMailSendsForMessages([third])).toEqual([])

      await rig.settleAccepted(await rig.workingSend(), 'owner-msg-2')
      acpLane.apply([{ type: 'turn.open', turn: 'owner-turn-2', at: Date.now() + 4 }])
      await sink.written?.()
      await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(4))
      const resumed = rig.dispatch.mock.calls[3]![0]
      expect(
        orchestrationMailNotice(resumed.body.from)?.messages.map(({ messageId }) => messageId)
      ).toEqual([third])
      await rig.settleAccepted(resumed.clientMessageId, 'mail-msg-2')
      await eventually(() => expect(db.getMessageById(third)?.read).toBe(1))
    } finally {
      acpLane?.dispose()
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  })
})
