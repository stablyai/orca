// Wake-by-default passive mail lane: only Orca-authored normal status mail with pre-upgrade-safe
// provenance parks on idle/non-steerable chats; everything else wakes as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageType } from '../../db/orchestration-records'
import type { StructuredSendAnswer } from '../../../../native-chat/agent-session-journal/journal-mail-observation'
import * as J from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import { BOT_SIDE_CHAT_NOTICE_SENDER } from '../../db/messages/message-orca-provenance'
import type { StructuredMailboxPointerHost } from './structured-mailbox-pointer-host-contract'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from './structured-mailbox-pointer-host'
import { OrchestrationMailboxOwner } from '../routing/mailbox-owner'
import { OrchestrationMailboxNotificationCoordinator } from '../notifications/mailbox-notification-coordinator'
import * as C from '../structured-mail/structured-mail-coalesce'
import { scanPassiveUnread } from '../../db/messages/undelivered-inbox-query'
import * as Q from '../questions/question-reconcile'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { HOST_TEST_NOW } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

const sid = (n: number) =>
  testOrcaSessionId(`00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
const mbx = (n: number) => `orca_session_id:${sid(n)}`
const [SESSION, MAILBOX] = [sid(11), mbx(11)]
const PASSIVE = '{"botRequest":{"kind":"status"},"passive":true}'
const WAIT = C.STRUCTURED_MAIL_COALESCE_MS
const noop = () => {}
const nil = () => null
type Extra = Partial<Parameters<OrchestrationDb['insertMessage']>[0]>

const APPROVAL_KEY = { provider: 'codex' as const, threadId: 't', turnId: 'f', ordinal: 1 }
type Approval = Extract<J.AgentJournalItemBody, { kind: 'approval' }>
const approvalItem = (ok: boolean): Approval => ({
  kind: 'approval',
  title: 'Run?',
  detail: null,
  options: [{ id: 'yes', label: 'Allow' }],
  resolution: ok
    ? { state: 'resolved', selectedOptionId: 'yes', resolvedBy: 'user', resolvedAt: Date.now() }
    : { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
})
type Card = { body: J.AgentJournalMessageItem; state: 'accepted' | 'waiting' }
function createChat() {
  const cards = new Map<string, Card>()
  const watchers = new Set<() => void>()
  const waiters = new Set<{ typeFilter: string[] | undefined }>()
  const obs = async (_: string, op: string): Promise<StructuredSendAnswer> =>
    cards.has(op) ? { kind: cards.get(op)!.state } : { kind: 'absent' }
  const c = {
    idle: true,
    queues: false,
    canJoinTurn: false,
    waiters,
    notify: () => watchers.forEach((w) => w()),
    handed: () =>
      [...cards.values()].map(
        (v) => orchestrationMailNotice(v.body.from)?.messages.map((m) => m.messageId) ?? []
      ),
    host: (min = false): StructuredMailboxPointerHost => ({
      send: async (i) => {
        if (!i.stillOwed()) {
          return { kind: 'obsolete' }
        }
        const state = cards.get(i.operationId)?.state ?? (c.queues ? 'waiting' : 'accepted')
        cards.set(i.operationId, { body: i.body, state })
        i.admitted?.()
        return state === 'waiting' ? { kind: 'queued' } : { kind: 'sent', state: 'accepted' }
      },
      observe: obs,
      wakeQueue: () => undefined,
      withdraw: obs,
      waitingCard: async (_s, op) => cards.get(op)?.state === 'waiting',
      ...(min ? {} : { idle: async () => c.idle, canJoinTurn: async () => c.canJoinTurn }),
      currentFence: () => 1,
      watchJournal: (_s, fn) => {
        watchers.add(fn)
        return () => watchers.delete(fn)
      }
    })
  }
  return c
}
type TestChat = ReturnType<typeof createChat>

const makeLane = (
  db: OrchestrationDb,
  host: StructuredMailboxPointerHost,
  m = MAILBOX,
  waiters?: TestChat['waiters']
) =>
  new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => waiters,
    resolveStructuredTarget: (h) => (h === m ? { sessionId: SESSION, dispatchId: null } : null),
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'peer', agent: null }),
    host
  })

const drain = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 8; i++) {
    await new Promise<void>((r) => setImmediate(r))
    await vi.advanceTimersByTimeAsync(0)
  }
}
const runLane = async (l: ReturnType<typeof makeLane>, m: string, ms = 0) => {
  l.deliverForHandle(m)
  await drain(ms)
}

describe('structured mail wake-by-default passive lane', () => {
  let db: OrchestrationDb
  let chat: TestChat
  const lane = (c = chat, m = MAILBOX, min = false) => makeLane(db, c.host(min), m, c.waiters)
  const parked = (id: string) => {
    const r = db.getMessageById(id)
    return [r?.read, r?.delivered_at, db.getStructuredMailSendsForMessages([id]).length]
  }
  const add = (s: string, type: MessageType = 'status', x?: Extra) =>
    db.insertMessage({ from: 'orca_session_id:peer', to: MAILBOX, subject: s, body: s, type, ...x })
  const addP = (s: string, x?: Extra) =>
    add(s, 'status', { payload: PASSIVE, orcaAuthored: 'bot-request', ...x })
  const bulk = (to: string, from: number, n: number) => {
    let seq = 0
    db.db.exec('BEGIN')
    for (let i = from; i < n; i++) {
      seq = addP(`p-${i}`, { to }).sequence
    }
    db.db.exec('COMMIT')
    return seq
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    db = new OrchestrationDb(':memory:')
    chat = createChat()
  })
  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  it('strips forged passive:true, rejects pre-upgrade caller payloads, and wakes every non-passive kind', async () => {
    const forged = add('forged', 'status', { payload: '{"passive":true,"keep":"yes"}' })
    expect([C.isPassive(forged), JSON.parse(forged.payload!)]).toEqual([false, { keep: 'yes' }])
    await runLane(lane(), MAILBOX, WAIT)
    expect(chat.handed()).toEqual([[forged.id]])

    const sideChat: Extra = { from: BOT_SIDE_CHAT_NOTICE_SENDER, orcaAuthored: 'side-chat-notice' }
    const itemMail: Extra = { from: BOT_ITEM_MAIL_SENDER, orcaAuthored: 'item-mail' }
    const cases: [string, MessageType, Extra?, number?, string?][] = [
      ['pre-q', 'question', undefined, 0, '{"passive":true}'],
      ['pre-h', 'handoff', undefined, 0, '{"passive":true}'],
      ['pre-s', 'status', undefined, WAIT, '{"passive":true}'],
      ['hi-s', 'status', { priority: 'high' }, 0, PASSIVE],
      ['question', 'question'],
      ['handoff', 'handoff'],
      ['worker_done', 'worker_done'],
      ['escalation', 'escalation'],
      ['reply_to', 'status', { replyTo: 'msg_orig' }],
      ['side-chat', 'status', sideChat],
      ['orca notice', 'status', { from: 'orca:bot-request' }],
      ['item mail', 'status', itemMail],
      ['unmarked FYI', 'status', undefined, WAIT]
    ]
    for (const [i, [name, type, extra, waitMs, raw]] of cases.entries()) {
      const [m, c] = [mbx(100 + i), createChat()]
      const row = add(name, type, { to: m, ...extra })
      if (raw) {
        db.db.prepare('UPDATE messages SET payload = ? WHERE id = ?').run(raw, row.id)
        const p = db.getMessageById(row.id)!
        expect(C.isPassive(p), name).toBe(false)
        expect([C.hasWakingUnread(db, m), Q.hasPendingFollowUpMail(db, [m], [])], name).toEqual([
          true,
          true
        ])
      }
      await runLane(lane(c, m), m, waitMs ?? 0)
      expect(c.handed(), name).toEqual([[row.id]])
    }
    const itemP = add('item-p', 'status', { ...itemMail, payload: '{"passive":true}' })
    expect(C.isPassive(itemP)).toBe(true)
  })

  it('parks passive mail on idle/queue-only chats, releases absent passive recovery, keeps mixed cards, folds into waking mail, joins steerable turns, and never parks dispatch', async () => {
    const delivery = lane()
    const [p1, p2] = [addP('s1'), addP('s2')]
    expect(C.isPassive(p1)).toBe(true)
    await runLane(delivery, MAILBOX, 60 * 60_000)
    expect(chat.handed()).toEqual([])
    expect(db.getUndeliveredUnreadMessages(MAILBOX).map((m) => m.id)).toEqual([p1.id, p2.id])
    chat.idle = false
    chat.queues = true
    chat.notify()
    await drain()
    expect(chat.handed()).toEqual([])
    chat.queues = false
    const wake = add('review', 'question')
    await runLane(delivery, MAILBOX)
    const p3 = addP('s3')
    await runLane(delivery, MAILBOX)
    expect(chat.handed()).toEqual([[p1.id, p2.id, wake.id]])
    delivery.forgetSession(SESSION)
    chat.canJoinTurn = true
    await runLane(delivery, MAILBOX)
    const disp = addP('dispatch', { to: 'dispatch:ctx_1' })
    await runLane(lane(chat, 'dispatch:ctx_1'), 'dispatch:ctx_1')
    expect(chat.handed()).toEqual([[p1.id, p2.id, wake.id], [p3.id], [disp.id]])
    const [minChat, minMsg] = [createChat(), addP('minimal')]
    await runLane(lane(minChat, MAILBOX, true), MAILBOX)
    expect(minChat.handed()).toEqual([[minMsg.id]])

    // Absent-journal recovery releases passive-only reservations (0 cards sent) and keeps mixed cards.
    const [rMbx, rChat] = [mbx(44), createChat()]
    const rLane = lane(rChat, rMbx)
    const rsv = (message_id: string, operation_id: string) =>
      db.reserveStructuredMailSend({
        mailbox_handle: rMbx,
        message_id,
        session_id: SESSION,
        operation_id,
        minted_at_ms: Date.now()
      })
    const [absentP, absentWake, mixP, mixW] = [
      addP('absent-p', { to: rMbx }),
      add('wake', 'question', { to: rMbx }),
      addP('mp', { to: rMbx }),
      add('mw', 'question', { to: rMbx })
    ]
    db.markAsDelivered([absentWake.id, mixP.id, mixW.id], rMbx)
    rsv(absentP.id, 'op-absent-p')
    await runLane(rLane, rMbx)
    expect([rChat.handed(), parked(absentP.id)]).toEqual([[], [0, null, 0]])
    db.markAsUndelivered([absentWake.id])
    await runLane(rLane, rMbx)
    rsv(mixP.id, 'op-mix')
    rsv(mixW.id, 'op-mix')
    await runLane(rLane, rMbx)
    expect(rChat.handed()).toEqual([
      [absentP.id, absentWake.id],
      [mixP.id, mixW.id]
    ])
  })

  it('cursor guards: paged owner hand-back, live typed waiter exclusion, and O(1) scan over 10k rows', async () => {
    const mkRun = (k: string) =>
      db.createRun({ objective: k, coordinatorHandle: k, coordinatorPaneKey: null })
    const [runA, runB] = [mkRun('A'), mkRun('B')]
    const [mB, detached] = [`run:${runB.id}`, 'term_detached_paged']
    db.db.exec('BEGIN')
    for (let i = 0; i < 50; i++) {
      add(`qA-${i}`, 'question', { to: detached, runId: runA.id })
    }
    const q51 = add('qB-51', 'question', { to: detached, runId: runB.id })
    db.db.exec('COMMIT')
    db.rememberRunCoordinatorHandle(runA.id, detached)
    db.rememberRunCoordinatorHandle(runB.id, detached)
    const parkedB = addP('parked-B', { to: mB, runId: runB.id })
    const laneB = lane(chat, mB)
    let coord!: OrchestrationMailboxNotificationCoordinator<{ typeFilter: string[] | undefined }>
    coord = new OrchestrationMailboxNotificationCoordinator({
      mailboxOwner: new OrchestrationMailboxOwner({
        getDb: () => db,
        getTerminal: nil,
        getTerminalProcessIncarnation: nil,
        onRoutedMessageTypes: noop,
        onForeignMailboxRouted: (m, t) => coord.notifyRoutedMailbox(m, t)
      }),
      pointerDelivery: { deliverForHandle: noop, deliver: noop, retirePty: noop },
      structuredPointerDelivery: laneB,
      getDb: () => db,
      getTerminalForHandle: nil,
      getPaneKeyForHandle: () => undefined,
      getMessageWaiters: () => undefined,
      hasTerminalHandle: () => false,
      deliverForHandle: (h, r) => coord.deliverForHandle(h, r),
      notifyMessageArrived: (h, t) => coord.notifyMessageArrived(h, t),
      resolveMessageWaiters: noop
    })
    await runLane(laneB, mB)
    expect(chat.handed()).toEqual([])
    coord.notifyMessageArrived(detached, 'question')
    await drain()
    expect(chat.handed()).toEqual([[q51.id, parkedB.id]])

    const bench = (m: string, targets: number[], ex: string[], fromSeq?: number) => {
      let [n, cur] = [0, 0]
      for (const target of targets) {
        cur = bulk(m, n, target)
        n = target
        if (fromSeq !== undefined) {
          expect(scanPassiveUnread(db, m, fromSeq, ex).through).toBe(cur)
        }
        const t0 = performance.now()
        for (let i = 0; i < 50; i++) {
          expect(scanPassiveUnread(db, m, cur, ex)).toEqual({ waking: false, through: cur })
        }
        expect((performance.now() - t0) / 50).toBeLessThan(1)
      }
      return cur
    }
    const [wMbx, wChat] = [mbx(22), createChat()]
    const [wLane, waiter] = [lane(wChat, wMbx), { typeFilter: ['question'] }]
    wChat.waiters.add(waiter)
    const heldQ = add('held', 'question', { to: wMbx })
    const p0 = addP('p0', { to: wMbx })
    await runLane(wLane, wMbx)
    bench(wMbx, [100, 1_000], ['question'], p0.sequence)
    await runLane(wLane, wMbx)
    expect(wChat.handed()).toEqual([])
    wChat.waiters.delete(waiter)
    await runLane(wLane, wMbx)
    expect(wChat.handed()[0]?.[0]).toBe(heldQ.id)
    const sMbx = mbx(33)
    const cur = bench(sMbx, [100, 1_000, 10_000], [])
    expect(C.hasWakingUnread(db, sMbx, [], cur)).toBe(false)
    const wake = add('wake', 'question', { to: sMbx })
    expect([
      scanPassiveUnread(db, sMbx, cur, []).waking,
      C.hasWakingUnread(db, sMbx, [], cur),
      wake.sequence > cur
    ]).toEqual([true, true, true])
  })

  it('55+ parked passive rows never stall question-reconcile or hide waking row #56', () => {
    const m = MAILBOX
    const taker = `session:${SESSION}`
    const msg = { from: 'orca_session_id:asker', to: m, subject: 'q', type: 'question' as const }
    const admitted = db.admitBotRequest({
      rootKey: 'root-passive-55',
      fromBotId: 'asker',
      toBotId: 'docs',
      purpose: 'question',
      depth: 1,
      record: '{}',
      message: msg
    })
    const qId = admitted.kind === 'sent' ? admitted.message.id : ''
    expect(admitted.kind).toBe('sent')
    db.markAsRead([qId], { kind: 'session', sessionId: SESSION })
    bulk(m, 0, 55)
    const woke = () => [
      C.hasWakingUnread(db, m),
      Q.hasPendingFollowUpMail(db, [m], []),
      Q.hasDeliverableFollowUpMail(db, [m], [])
    ]
    const no = () => false
    const facts = { running: no, mailboxes: () => [m], handingOver: no, dispatchParty: nil }
    expect(woke()).toEqual([false, false, false])
    expect(Q.reconcileQuestions(db, facts, () => 'told', taker)).toEqual([
      { messageId: qId, taker, kind: 'bot' }
    ])
    add('wake #56', 'question', { payload: '{"botRequest":{"kind":"question"}}' })
    expect(woke()).toEqual([true, true, true])
  })

  it('real host parks behind failedTurn/prompt, joins steerable turn, skips queue-only, and aborts on beforeRun, post-admitted, and post-claim turn-end races', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(HOST_TEST_NOW)
    const rig = await createQueuedMessageTestRig({ sessionId: SESSION })
    let acp: AcpStructuredLane | undefined
    try {
      setStructuredAgentSessionHost(rig.host)
      await rig.store.setSessionTabVisibility(SESSION, true)
      const { sessions } = rig.host.collaboratorsForTests()
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      const gen = sessions.get(SESSION)?.child?.generation
      const events = rig.providerEvents()
      const sink = providerTimelineSink(events)
      if (!gen || !sink) {
        throw new Error('expected attached provider')
      }
      const log = recordingStructuredAgentSessionLogger().logger
      acp = new AcpStructuredLane({
        sink,
        sessionId: SESSION,
        agent: 'codex',
        agentName: 'Bot',
        generation: gen,
        providerSessionId: 't',
        dialect: OPENCODE_ACP_DIALECT,
        logger: log,
        onInputAccepted: noop,
        onFailed: (r) => {
          throw new Error(r)
        }
      })
      const hooks: Partial<Record<'beforeRun' | 'admitted', () => Promise<void>>> = {}
      const origSend = rig.host.send.bind(rig.host)
      const wrap = (k: 'beforeRun' | 'admitted', fn?: () => unknown) => async () => {
        await fn?.()
        const h = hooks[k]
        hooks[k] = undefined
        await h?.()
      }
      rig.host.send = (c, p) =>
        origSend(c, {
          ...p,
          beforeRun: wrap('beforeRun', p.beforeRun),
          admitted: wrap('admitted', p.admitted)
        })
      const delivery = makeLane(db, createStructuredMailboxPointerHost())
      const deliverOnce = () =>
        new Promise<void>((r) => delivery.deliverForHandle(MAILBOX, undefined, r))
      const apply = async (ev: Parameters<AcpStructuredLane['apply']>[0]) => {
        acp!.apply(ev)
        await sink.written?.()
      }
      const endTurn = (turn: string, outcome: 'success' | 'failure', dt: number) =>
        apply([{ type: 'turn.end', turn, state: 'completed', outcome, at: Date.now() + dt }])
      const openTurn = async (turn: string, dt: number, key: string) => {
        await rig.settleAccepted(await rig.workingSend(), key)
        await apply([{ type: 'turn.open', turn, at: Date.now() + dt }])
      }
      const setApproval = async (ok: boolean) => {
        events.appendItem(APPROVAL_KEY, approvalItem(ok), {
          turnScope: J.AGENT_JOURNAL_THREAD_SCOPE
        })
        await rig.host.flushStreamedEvents(SESSION)
      }
      const expectJoined = async (idx: number, ids: string[], key: string) => {
        await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(idx + 1))
        const call = rig.dispatch.mock.calls[idx]![0]
        const got = orchestrationMailNotice(call.body.from)?.messages.map((m) => m.messageId)
        expect(got).toEqual(ids)
        await rig.settleAccepted(call.clientMessageId, key)
        await eventually(() =>
          expect(ids.every((id) => db.getMessageById(id)?.read === 1)).toBe(true)
        )
      }
      const sendP = async (s: string) => {
        const id = addP(s).id
        await deliverOnce()
        return id
      }

      await apply([{ type: 'turn.open', turn: 'f', at: Date.now() }])
      await endTurn('f', 'failure', 1)
      const first = await sendP('s1')
      await setApproval(false)
      const second = await sendP('s2')
      expect([rig.dispatch.mock.calls.length, await rig.drafts()]).toEqual([0, []])
      await setApproval(true)
      await openTurn('owner-turn', 2, 'owner-msg-1')
      await expectJoined(1, [first, second], 'mail-msg-1')
      rig.adapter.steeringMode = () => 'queue'
      const third = await sendP('s3')
      expect([rig.dispatch.mock.calls.length, await rig.drafts()]).toEqual([2, []])
      // Before-commit race: turn ends after beforeRun, before journal write commits.
      rig.adapter.steeringMode = () => 'inject'
      hooks.beforeRun = () => endTurn('owner-turn', 'success', 3)
      await deliverOnce()
      const raced3 = [rig.dispatch.mock.calls.length, await rig.drafts(), parked(third)]
      expect(raced3).toEqual([2, [], [0, null, 0]])
      await openTurn('owner-turn-2', 4, 'owner-msg-2')
      await expectJoined(3, [third], 'mail-msg-2')
      expect(rig.dispatch.mock.calls[3]![0].liveTurnId).toBe('p:t:owner-turn-2')
      // Post-admitted / pre-claim race: turn ends after card admission, before queue claim.
      hooks.admitted = () => endTurn('owner-turn-2', 'success', 5)
      const fourth = await sendP('s4')
      await eventually(async () => {
        expect([await rig.drafts(), parked(fourth)]).toEqual([[], [0, null, 0]])
      })
      expect(rig.dispatch).toHaveBeenCalledTimes(4)
      const wakeAfter = add('wake', 'question').id
      delivery.deliverForHandle(MAILBOX)
      await expectJoined(4, [fourth, wakeAfter], 'mail-msg-3')
      // Post-claim / pre-handover race: turn ends in onMessageAdmitted on joinsRunningTurn.
      await openTurn('owner-turn-3', 6, 'owner-msg-3')
      const origAdmit = rig.host.deps.onMessageAdmitted
      let racedClaim = false
      rig.host.deps.onMessageAdmitted = (msg) => {
        origAdmit?.(msg)
        if (msg.joinsRunningTurn && !racedClaim) {
          racedClaim = true
          void endTurn('owner-turn-3', 'success', 7)
        }
      }
      const fifth = await sendP('s5')
      await eventually(async () => {
        expect([racedClaim, await rig.drafts(), parked(fifth)]).toEqual([true, [], [0, null, 0]])
      })
      expect(rig.dispatch).toHaveBeenCalledTimes(6)
      expect((await rig.host.currentWork(SESSION))?.activeTurnId()).toBeNull()
      const wake2 = add('wake2', 'question').id
      delivery.deliverForHandle(MAILBOX)
      await expectJoined(6, [fifth, wake2], 'mail-msg-4')
    } finally {
      acp?.dispose()
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  })
})
