// Wake-by-default passive mail lane: only Orca-authored `passive: true` mail parks on idle or
// non-steerable chats; everything else (including caller-forged `{"passive":true}`) wakes as before.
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
import { BOT_SIDE_CHAT_NOTICE_SENDER } from '../../db/messages/message-orca-provenance'
import type { StructuredMailboxPointerHost } from './structured-mailbox-pointer-host-contract'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from './structured-mailbox-pointer-host'
import {
  hasWakingUnread,
  isPassive,
  STRUCTURED_MAIL_COALESCE_MS
} from '../structured-mail/structured-mail-coalesce'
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

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000011')
const MAILBOX = `orca_session_id:${SESSION}`

class PassiveTestChat {
  cards = new Map<string, { body: AgentJournalMessageItem; state: 'accepted' | 'waiting' }>()
  idle = true
  queues = false
  canJoinTurn = false
  waiters = new Set<{ typeFilter: string[] | undefined }>()
  private readonly watchers = new Set<() => void>()

  host(minimal = false): StructuredMailboxPointerHost {
    const obs = (op: string): StructuredSendAnswer => {
      const state = this.cards.get(op)?.state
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
      observe: async (_s, op) => obs(op),
      observeMail: async (a) => ({
        epoch: 'e1',
        state: obs(a.operation_id),
        body: this.cards.get(a.operation_id)?.body ?? null,
        withdrawal: 'unknown'
      }),
      wakeQueue: () => undefined,
      withdraw: async (_s, op) => obs(op),
      waitingCard: async (_s, op) => this.cards.get(op)?.state === 'waiting',
      ...(minimal
        ? {}
        : { idle: async () => this.idle, canJoinTurn: async () => this.canJoinTurn }),
      currentFence: () => 1,
      watchJournal: (_s, onActivity) => {
        this.watchers.add(onActivity)
        return () => this.watchers.delete(onActivity)
      }
    }
  }

  notifyJournal(): void {
    Array.from(this.watchers).forEach((w) => w())
  }

  handed(): string[][] {
    return [...this.cards.values()].map(
      (c) => orchestrationMailNotice(c.body.from)?.messages.map(({ messageId }) => messageId) ?? []
    )
  }
}

const createLane = (
  db: OrchestrationDb,
  chat: PassiveTestChat,
  mailbox = MAILBOX,
  minimal = false
) =>
  new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => chat.waiters,
    resolveStructuredTarget: (h) =>
      h === mailbox ? { sessionId: SESSION, dispatchId: null } : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'peer', agent: null }),
    host: chat.host(minimal)
  })

async function drain(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 8; i++) {
    await new Promise<void>((r) => setImmediate(r))
    await vi.advanceTimersByTimeAsync(0)
  }
}

describe('structured mail wake-by-default passive lane', () => {
  let db: OrchestrationDb
  let chat: PassiveTestChat

  const insert = (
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
    })

  const insertPassive = (
    subject: string,
    extra?: Partial<Parameters<OrchestrationDb['insertMessage']>[0]>
  ) =>
    insert(subject, 'status', {
      payload: '{"passive":true}',
      orcaAuthored: 'bot-request',
      ...extra
    })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    db = new OrchestrationDb(':memory:')
    chat = new PassiveTestChat()
  })

  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  it('strips caller-forged passive:true at insert so forged mail still wakes idle chats', async () => {
    const forged = insert('forged', 'status', { payload: '{"passive":true,"keep":"yes"}' })
    expect(isPassive(forged)).toBe(false)
    expect(JSON.parse(forged.payload!)).toEqual({ keep: 'yes' })

    createLane(db, chat).deliverForHandle(MAILBOX)
    await drain(STRUCTURED_MAIL_COALESCE_MS)
    expect(chat.handed()).toEqual([[forged.id]])
  })

  it('wakes idle chats by default for every non-passive message kind', async () => {
    type Case = [
      string,
      MessageType,
      Partial<Parameters<OrchestrationDb['insertMessage']>[0]>?,
      number?
    ]
    const cases: Case[] = [
      ['question', 'question'],
      ['handoff', 'handoff'],
      ['worker_done', 'worker_done'],
      ['escalation', 'escalation'],
      ['reply_to', 'status', { replyTo: 'msg_orig' }],
      [
        'side-chat alert',
        'status',
        { from: BOT_SIDE_CHAT_NOTICE_SENDER, orcaAuthored: 'side-chat-notice' }
      ],
      ['sender notice', 'status', { from: 'orca:bot-request' }],
      ['item mail', 'status', { from: BOT_ITEM_MAIL_SENDER, orcaAuthored: 'item-mail' }],
      ['unmarked status FYI', 'status', undefined, STRUCTURED_MAIL_COALESCE_MS]
    ]
    for (const [name, type, extra, waitMs] of cases) {
      const localDb = new OrchestrationDb(':memory:')
      const localChat = new PassiveTestChat()
      try {
        const msg = localDb.insertMessage({
          from: 'orca_session_id:peer',
          to: MAILBOX,
          subject: name,
          body: name,
          type,
          ...extra
        })
        createLane(localDb, localChat).deliverForHandle(MAILBOX)
        await drain(waitMs ?? 0)
        expect(localChat.handed(), name).toEqual([[msg.id]])
      } finally {
        localDb.close()
      }
    }
  })

  it('parks passive mail on idle chat, folds into waking mail, stays readable via check, never parks dispatch, and preserves minimal host', async () => {
    const delivery = createLane(db, chat)
    const p1 = insertPassive('status 1')
    const p2 = insertPassive('status 2')
    expect(isPassive(p1)).toBe(true)

    delivery.deliverForHandle(MAILBOX)
    await drain(60 * 60_000)
    expect(chat.handed()).toEqual([])
    expect(db.getUndeliveredUnreadMessages(MAILBOX).map((m) => m.id)).toEqual([p1.id, p2.id])

    const wake = insert('need review', 'question')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[p1.id, p2.id, wake.id]])

    const dispatchMsg = insertPassive('dispatch note', { to: 'dispatch:ctx_1' })
    createLane(db, chat, 'dispatch:ctx_1').deliverForHandle('dispatch:ctx_1')
    await drain()
    expect(chat.handed()).toEqual([[p1.id, p2.id, wake.id], [dispatchMsg.id]])

    const minimalChat = new PassiveTestChat()
    const minimalMsg = insertPassive('minimal host note')
    createLane(db, minimalChat, MAILBOX, true).deliverForHandle(MAILBOX)
    await drain()
    expect(minimalChat.handed()).toEqual([[minimalMsg.id]])
  })

  it('joins when canJoinTurn becomes true, skips queue-only chats, and clears on forgetSession', async () => {
    const delivery = createLane(db, chat)
    const p1 = insertPassive('status 1')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])

    chat.idle = false
    chat.canJoinTurn = false
    chat.queues = true
    chat.notifyJournal()
    await drain()
    const p2 = insertPassive('status 2')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])

    delivery.forgetSession(SESSION)
    chat.canJoinTurn = true
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[p1.id, p2.id]])
  })

  it('55+ parked passive rows never stall question-reconcile or hide waking row #56', () => {
    const taker = `session:${SESSION}`
    const admitted = db.admitBotRequest({
      rootKey: 'root-passive-55',
      fromBotId: 'asker',
      toBotId: 'docs',
      purpose: 'question',
      depth: 1,
      record: '{}',
      message: { from: 'orca_session_id:asker', to: MAILBOX, subject: 'q', type: 'question' }
    })
    if (admitted.kind !== 'sent') {
      throw new Error('expected question admitted')
    }
    db.markAsRead([admitted.message.id], { kind: 'session', sessionId: SESSION })

    for (let i = 0; i < 55; i++) {
      insertPassive(`passive-${i}`)
    }
    expect(hasWakingUnread(db, MAILBOX)).toBe(false)
    expect(hasPendingFollowUpMail(db, [MAILBOX], [])).toBe(false)
    expect(hasDeliverableFollowUpMail(db, [MAILBOX], [])).toBe(false)

    const facts: QuestionPartyFacts = {
      running: () => false,
      mailboxes: () => [MAILBOX],
      handingOver: () => false,
      dispatchParty: () => null
    }
    expect(reconcileQuestions(db, facts, () => 'told', taker)).toEqual([
      { messageId: admitted.message.id, taker, kind: 'bot' }
    ])

    // Row #56 has a JSON payload without `passive`: must not be hidden by 55 passive rows.
    insert('waking #56', 'question', { payload: '{"botRequest":{"kind":"question"}}' })
    expect(hasWakingUnread(db, MAILBOX)).toBe(true)
    expect(hasPendingFollowUpMail(db, [MAILBOX], [])).toBe(true)
    expect(hasDeliverableFollowUpMail(db, [MAILBOX], [])).toBe(true)
  })

  it('real host parks behind failedTurn/prompt, joins steerable turn, skips queue-only, and aborts on beforeRun TOCTOU', async () => {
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
        resolveStructuredTarget: (h) =>
          h === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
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
      const deliverOnce = () =>
        new Promise<void>((r) => delivery.deliverForHandle(MAILBOX, undefined, r))
      const setApproval = (resolved: boolean) =>
        rig.providerEvents().appendItem(
          { provider: 'codex', threadId: 'fixture-thread', turnId: 'failed-turn', ordinal: 1 },
          {
            kind: 'approval',
            title: 'Run command?',
            detail: null,
            options: [{ id: 'yes', label: 'Allow' }],
            resolution: resolved
              ? {
                  state: 'resolved',
                  selectedOptionId: 'yes',
                  resolvedBy: 'user',
                  resolvedAt: Date.now()
                }
              : { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
          },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )

      // 1. Behind failedTurn and actionable prompt: stays parked.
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
      const first = insertPassive('status 1').id
      await deliverOnce()
      setApproval(false)
      await rig.host.flushStreamedEvents(SESSION)
      const second = insertPassive('status 2').id
      await deliverOnce()
      expect(rig.dispatch).toHaveBeenCalledTimes(0)
      expect(await rig.drafts()).toEqual([])

      // 2. Running steerable turn: folds both parked passive messages in.
      setApproval(true)
      await rig.host.flushStreamedEvents(SESSION)
      await rig.settleAccepted(await rig.workingSend(), 'owner-msg-1')
      acpLane.apply([{ type: 'turn.open', turn: 'owner-turn', at: Date.now() + 2 }])
      await sink.written?.()
      await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
      const mailCall = rig.dispatch.mock.calls[1]![0]
      expect(orchestrationMailNotice(mailCall.body.from)?.messages.map((m) => m.messageId)).toEqual(
        [first, second]
      )
      await rig.settleAccepted(mailCall.clientMessageId, 'mail-msg-1')
      await eventually(() =>
        expect([first, second].map((id) => db.getMessageById(id)?.read)).toEqual([1, 1])
      )

      // 3. Queue-only chat: never queues passive mail.
      rig.adapter.steeringMode = () => 'queue'
      const third = insertPassive('status 3').id
      await deliverOnce()
      expect(rig.dispatch).toHaveBeenCalledTimes(2)
      expect(await rig.drafts()).toEqual([])

      // 4. TOCTOU race: turn ends between canJoinTurn and beforeRun -> refused cleanly, stays unread.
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
      await deliverOnce()
      expect(rig.dispatch).toHaveBeenCalledTimes(2)
      expect(await rig.drafts()).toEqual([])
      expect(db.getMessageById(third)?.read).toBe(0)
      expect(db.getMessageById(third)?.delivered_at).toBeNull()
      expect(db.getStructuredMailSendsForMessages([third])).toEqual([])

      // Joins the next steerable turn cleanly.
      await rig.settleAccepted(await rig.workingSend(), 'owner-msg-2')
      acpLane.apply([{ type: 'turn.open', turn: 'owner-turn-2', at: Date.now() + 4 }])
      await sink.written?.()
      await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(4))
      const resumed = rig.dispatch.mock.calls[3]![0]
      expect(orchestrationMailNotice(resumed.body.from)?.messages.map((m) => m.messageId)).toEqual([
        third
      ])
      await rig.settleAccepted(resumed.clientMessageId, 'mail-msg-2')
      await eventually(() => expect(db.getMessageById(third)?.read).toBe(1))
    } finally {
      acpLane?.dispose()
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  })
})
