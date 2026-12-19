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
import { scanPassiveUnread } from '../../db/messages/undelivered-inbox-query'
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
type InsertExtra = Partial<Parameters<OrchestrationDb['insertMessage']>[0]>

const insertMsg = (
  d: OrchestrationDb,
  s: string,
  type: MessageType = 'status',
  extra?: InsertExtra
) =>
  d.insertMessage({
    from: 'orca_session_id:peer',
    to: MAILBOX,
    subject: s,
    body: s,
    type,
    ...extra
  })
const insertPassiveMsg = (d: OrchestrationDb, s: string, extra?: InsertExtra) =>
  insertMsg(d, s, 'status', { payload: '{"passive":true}', orcaAuthored: 'bot-request', ...extra })

class PassiveTestChat {
  cards = new Map<string, { body: AgentJournalMessageItem; state: 'accepted' | 'waiting' }>()
  idle = true
  queues = false
  canJoinTurn = false
  waiters = new Set<{ typeFilter: string[] | undefined }>()
  private readonly watchers = new Set<() => void>()

  host(minimal = false): StructuredMailboxPointerHost {
    const obs = (op: string): StructuredSendAnswer =>
      this.cards.has(op) ? { kind: this.cards.get(op)!.state } : { kind: 'absent' }
    return {
      send: async (input) => {
        if (!input.stillOwed()) {
          return { kind: 'obsolete' }
        }
        const state =
          this.cards.get(input.operationId)?.state ?? (this.queues ? 'waiting' : 'accepted')
        this.cards.set(input.operationId, { body: input.body, state })
        input.admitted?.()
        return state === 'waiting' ? { kind: 'queued' } : { kind: 'sent', state: 'accepted' }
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

  notifyJournal = () => Array.from(this.watchers).forEach((w) => w())
  handed = () =>
    [...this.cards.values()].map(
      (c) => orchestrationMailNotice(c.body.from)?.messages.map(({ messageId }) => messageId) ?? []
    )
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
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    db = new OrchestrationDb(':memory:')
    chat = new PassiveTestChat()
  })
  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  it('strips caller-forged passive:true at insert and wakes idle chats by default for every non-passive kind', async () => {
    const forged = insertMsg(db, 'forged', 'status', { payload: '{"passive":true,"keep":"yes"}' })
    expect(isPassive(forged)).toBe(false)
    expect(JSON.parse(forged.payload!)).toEqual({ keep: 'yes' })
    createLane(db, chat).deliverForHandle(MAILBOX)
    await drain(STRUCTURED_MAIL_COALESCE_MS)
    expect(chat.handed()).toEqual([[forged.id]])

    const cases: [string, MessageType, InsertExtra?, number?][] = [
      ['question', 'question'],
      ['handoff', 'handoff'],
      ['worker_done', 'worker_done'],
      ['escalation', 'escalation'],
      ['reply_to', 'status', { replyTo: 'msg_orig' }],
      [
        'side-chat',
        'status',
        { from: BOT_SIDE_CHAT_NOTICE_SENDER, orcaAuthored: 'side-chat-notice' }
      ],
      ['orca notice', 'status', { from: 'orca:bot-request' }],
      ['item mail', 'status', { from: BOT_ITEM_MAIL_SENDER, orcaAuthored: 'item-mail' }],
      ['unmarked FYI', 'status', undefined, STRUCTURED_MAIL_COALESCE_MS]
    ]
    for (const [name, type, extra, waitMs] of cases) {
      const m = `orca_session_id:${testOrcaSessionId(`00000000-0000-4000-8000-00000000010${cases.findIndex(([k]) => k === name)}`)}`
      const localChat = new PassiveTestChat()
      const msg = insertMsg(db, name, type, { to: m, ...extra })
      createLane(db, localChat, m).deliverForHandle(m)
      await drain(waitMs ?? 0)
      expect(localChat.handed(), name).toEqual([[msg.id]])
    }
  })

  it('parks passive mail on idle/queue-only chats, folds into waking mail, joins steerable turns, never parks dispatch, and preserves minimal host', async () => {
    const delivery = createLane(db, chat)
    const p1 = insertPassiveMsg(db, 'status 1')
    const p2 = insertPassiveMsg(db, 'status 2')
    expect(isPassive(p1)).toBe(true)

    delivery.deliverForHandle(MAILBOX)
    await drain(60 * 60_000)
    expect(chat.handed()).toEqual([])
    expect(db.getUndeliveredUnreadMessages(MAILBOX).map((m) => m.id)).toEqual([p1.id, p2.id])

    chat.idle = false
    chat.canJoinTurn = false
    chat.queues = true
    chat.notifyJournal()
    await drain()
    expect(chat.handed()).toEqual([])

    chat.queues = false
    const wake = insertMsg(db, 'need review', 'question')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[p1.id, p2.id, wake.id]])

    const p3 = insertPassiveMsg(db, 'status 3')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[p1.id, p2.id, wake.id]])
    delivery.forgetSession(SESSION)
    chat.canJoinTurn = true
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[p1.id, p2.id, wake.id], [p3.id]])

    const dispatchMsg = insertPassiveMsg(db, 'dispatch note', { to: 'dispatch:ctx_1' })
    createLane(db, chat, 'dispatch:ctx_1').deliverForHandle('dispatch:ctx_1')
    await drain()
    expect(chat.handed()).toEqual([[p1.id, p2.id, wake.id], [p3.id], [dispatchMsg.id]])

    const minimalChat = new PassiveTestChat()
    const minimalMsg = insertPassiveMsg(db, 'minimal host note')
    createLane(db, minimalChat, MAILBOX, true).deliverForHandle(MAILBOX)
    await drain()
    expect(minimalChat.handed()).toEqual([[minimalMsg.id]])
  })

  it('cursor guards: older-sequence hand-back and live typed waiter exclusion still wake, and incremental scan stays O(1) across 100/1000/10000 parked rows', async () => {
    // (i) Older-sequence hand-back while parked wakes immediately after resetPassiveCursor.
    const delivery = createLane(db, chat)
    const olderWake = insertMsg(db, 'older reserved', 'question')
    db.markAsDelivered([olderWake.id], MAILBOX)
    const [p1, p2] = [insertPassiveMsg(db, 'p1'), insertPassiveMsg(db, 'p2')]
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])
    db.db.prepare('UPDATE messages SET delivered_at = NULL WHERE id = ?').run(olderWake.id)
    delivery.resetPassiveCursor(MAILBOX)
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[olderWake.id, p1.id, p2.id]])

    // (ii) Held/excluded row at seq 1 lets `through` advance O(1) over 100/1000 passive rows, and
    // wakes immediately once `excludeTypes` clears (waiter exits).
    const benchScan = (m: string, c: number, ex: string[]) => {
      const t0 = performance.now()
      for (let i = 0; i < 50; i++) {
        expect(scanPassiveUnread(db, m, c, ex)).toEqual({ waking: false, through: c })
      }
      expect((performance.now() - t0) / 50).toBeLessThan(1)
    }
    const wMailbox = `orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-000000000022')}`
    const wChat = new PassiveTestChat()
    const wLane = createLane(db, wChat, wMailbox)
    const typedWaiter = { typeFilter: ['question'] }
    wChat.waiters.add(typedWaiter)
    const [heldQ, firstPassive] = [
      insertMsg(db, 'held q', 'question', { to: wMailbox }),
      insertPassiveMsg(db, 'parked-a', { to: wMailbox })
    ]
    wLane.deliverForHandle(wMailbox)
    await drain()
    expect(wChat.handed()).toEqual([])
    let [heldN, heldCursor] = [0, firstPassive.sequence]
    for (const target of [100, 1_000]) {
      db.db.exec('BEGIN')
      for (; heldN < target; heldN++) {
        heldCursor = insertPassiveMsg(db, `hp-${heldN}`, { to: wMailbox }).sequence
      }
      db.db.exec('COMMIT')
      expect(scanPassiveUnread(db, wMailbox, firstPassive.sequence, ['question'])).toEqual({
        waking: false,
        through: heldCursor
      })
      benchScan(wMailbox, heldCursor, ['question'])
    }
    wLane.deliverForHandle(wMailbox)
    await drain()
    expect(wChat.handed()).toEqual([])
    wChat.waiters.delete(typedWaiter)
    wLane.deliverForHandle(wMailbox)
    await drain()
    expect(wChat.handed()[0]?.[0]).toBe(heldQ.id)

    // (iii) Incremental scan stays O(1) across 100 / 1,000 / 10,000 parked rows.
    const sMailbox = `orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-000000000033')}`
    let inserted = 0
    let cursor = 0
    for (const n of [100, 1_000, 10_000]) {
      db.db.exec('BEGIN')
      for (; inserted < n; inserted++) {
        cursor = insertPassiveMsg(db, `p-${inserted}`, { to: sMailbox }).sequence
      }
      db.db.exec('COMMIT')
      benchScan(sMailbox, cursor, [])
    }
    expect(hasWakingUnread(db, sMailbox, [], cursor)).toBe(false)
    const wake = insertMsg(db, 'wake', 'question', { to: sMailbox })
    expect(scanPassiveUnread(db, sMailbox, cursor, []).waking).toBe(true)
    expect(hasWakingUnread(db, sMailbox, [], cursor)).toBe(true)
    expect(wake.sequence).toBeGreaterThan(cursor)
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
    expect(admitted.kind).toBe('sent')
    const questionId = admitted.kind === 'sent' ? admitted.message.id : ''
    db.markAsRead([questionId], { kind: 'session', sessionId: SESSION })
    for (let i = 0; i < 55; i++) {
      insertPassiveMsg(db, `passive-${i}`)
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
      { messageId: questionId, taker, kind: 'bot' }
    ])
    insertMsg(db, 'waking #56', 'question', { payload: '{"botRequest":{"kind":"question"}}' })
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
      let afterBeforeRun: (() => Promise<void>) | undefined
      const origSend = rig.host.send.bind(rig.host)
      rig.host.send = (sendCaller, sendParams) =>
        origSend(sendCaller, {
          ...sendParams,
          beforeRun: async () => {
            await sendParams.beforeRun?.()
            const hook = afterBeforeRun
            afterBeforeRun = undefined
            await hook?.()
          }
        })
      const delivery = new OrchestrationStructuredMailboxPointerDelivery({
        getDb: () => db,
        getMessageWaiters: () => undefined,
        resolveStructuredTarget: (h) =>
          h === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
        mailboxEnded: () => false,
        unresolvedCustody: () => 'elsewhere',
        getCliCommand: () => 'orca',
        senderSnapshot: () => ({ name: 'peer', agent: null }),
        host: createStructuredMailboxPointerHost()
      })
      const deliverOnce = () =>
        new Promise<void>((r) => delivery.deliverForHandle(MAILBOX, undefined, r))
      const apply = async (events: Parameters<AcpStructuredLane['apply']>[0]) => {
        acpLane!.apply(events)
        await sink.written?.()
      }
      const endTurn = (turn: string, outcome: 'success' | 'failure', dt: number) =>
        apply([{ type: 'turn.end', turn, state: 'completed', outcome, at: Date.now() + dt }])
      const setApproval = async (resolved: boolean) => {
        const res = resolved
          ? ({
              state: 'resolved',
              selectedOptionId: 'yes',
              resolvedBy: 'user',
              resolvedAt: Date.now()
            } as const)
          : ({
              state: 'pending',
              selectedOptionId: null,
              resolvedBy: null,
              resolvedAt: null
            } as const)
        rig.providerEvents().appendItem(
          { provider: 'codex', threadId: 'fixture-thread', turnId: 'failed-turn', ordinal: 1 },
          {
            kind: 'approval',
            title: 'Run?',
            detail: null,
            options: [{ id: 'yes', label: 'Allow' }],
            resolution: res
          },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
        await rig.host.flushStreamedEvents(SESSION)
      }
      const expectJoined = async (callIndex: number, ids: string[], msgKey: string) => {
        await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(callIndex + 1))
        const call = rig.dispatch.mock.calls[callIndex]![0]
        expect(orchestrationMailNotice(call.body.from)?.messages.map((m) => m.messageId)).toEqual(
          ids
        )
        await rig.settleAccepted(call.clientMessageId, msgKey)
        await eventually(() =>
          expect(ids.map((id) => db.getMessageById(id)?.read)).toEqual(ids.map(() => 1))
        )
      }

      // 1. Behind failedTurn and actionable prompt: stays parked.
      await apply([{ type: 'turn.open', turn: 'failed-turn', at: Date.now() }])
      await endTurn('failed-turn', 'failure', 1)
      const first = insertPassiveMsg(db, 'status 1').id
      await deliverOnce()
      await setApproval(false)
      const second = insertPassiveMsg(db, 'status 2').id
      await deliverOnce()
      expect([rig.dispatch.mock.calls.length, await rig.drafts()]).toEqual([0, []])

      // 2. Running steerable turn: folds both parked passive messages in.
      await setApproval(true)
      await rig.settleAccepted(await rig.workingSend(), 'owner-msg-1')
      await apply([{ type: 'turn.open', turn: 'owner-turn', at: Date.now() + 2 }])
      await expectJoined(1, [first, second], 'mail-msg-1')

      // 3. Queue-only chat: never queues passive mail.
      rig.adapter.steeringMode = () => 'queue'
      const third = insertPassiveMsg(db, 'status 3').id
      await deliverOnce()
      expect([rig.dispatch.mock.calls.length, await rig.drafts()]).toEqual([2, []])

      // 4. Atomic admission race: turn ends AFTER beforeRun passes and BEFORE journal admission
      // write commits -> queueOnly:'active-turn' refuses without starting an idle turn, stays parked.
      rig.adapter.steeringMode = () => 'inject'
      afterBeforeRun = () => endTurn('owner-turn', 'success', 3)
      await deliverOnce()
      expect([
        rig.dispatch.mock.calls.length,
        await rig.drafts(),
        db.getMessageById(third)?.read,
        db.getMessageById(third)?.delivered_at,
        db.getStructuredMailSendsForMessages([third])
      ]).toEqual([2, [], 0, null, []])

      // Joins the next steerable turn cleanly.
      await rig.settleAccepted(await rig.workingSend(), 'owner-msg-2')
      await apply([{ type: 'turn.open', turn: 'owner-turn-2', at: Date.now() + 4 }])
      await expectJoined(3, [third], 'mail-msg-2')
    } finally {
      acpLane?.dispose()
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  })
})
