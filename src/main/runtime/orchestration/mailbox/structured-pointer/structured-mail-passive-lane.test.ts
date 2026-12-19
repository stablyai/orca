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
const [noop, nil, no] = [() => {}, () => null, () => false]
type Extra = Partial<Parameters<OrchestrationDb['insertMessage']>[0]>

const APPROVAL_KEY = { provider: 'codex' as const, threadId: 't', turnId: 'f', ordinal: 1 }
const approvalItem = (ok: boolean): Extract<J.AgentJournalItemBody, { kind: 'approval' }> => ({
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
  const [cards, watchers] = [new Map<string, Card>(), new Set<() => void>()]
  const waiters = new Set<{ typeFilter: string[] | undefined }>()
  const obs = async (_: string, op: string): Promise<StructuredSendAnswer> =>
    cards.has(op) ? { kind: cards.get(op)!.state } : { kind: 'absent' }
  let onCanJoin: (() => void) | undefined
  const c = {
    idle: true,
    queues: false,
    canJoinTurn: false,
    setOnCanJoin: (fn: () => void) => (onCanJoin = fn),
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
      wakeQueue: noop,
      withdraw: obs,
      waitingCard: async (_s, op) => cards.get(op)?.state === 'waiting',
      idle: min ? undefined : async () => c.idle,
      canJoinTurn: min ? undefined : async () => (onCanJoin?.(), c.canJoinTurn),
      currentFence: () => 1,
      watchJournal: (_s, fn) => (watchers.add(fn), () => watchers.delete(fn))
    })
  }
  return c
}
type TestChat = ReturnType<typeof createChat>

const drain = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 8; i++) {
    await new Promise<void>((r) => setImmediate(r))
    await vi.advanceTimersByTimeAsync(0)
  }
}

describe('structured mail wake-by-default passive lane', () => {
  let db: OrchestrationDb
  let chat: TestChat
  const makeLane = (host: StructuredMailboxPointerHost, m = MAILBOX, w?: TestChat['waiters']) =>
    new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => w,
      resolveStructuredTarget: (h) => (h === m ? { sessionId: SESSION, dispatchId: null } : null),
      mailboxEnded: () => false,
      unresolvedCustody: () => 'elsewhere',
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'peer', agent: null }),
      host
    })
  const lane = (c = chat, m = MAILBOX, min = false) => makeLane(c.host(min), m, c.waiters)
  const runLane = async (l: ReturnType<typeof makeLane>, m: string, ms = 0) => (
    l.deliverForHandle(m),
    drain(ms)
  )
  const parked = (id: string) => [
    db.getMessageById(id)?.read,
    db.getMessageById(id)?.delivered_at,
    db.getStructuredMailSendsForMessages([id]).length
  ]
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
  beforeEach(
    () => (
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }),
      (db = new OrchestrationDb(':memory:')),
      (chat = createChat())
    )
  )
  afterEach(() => (db.close(), vi.useRealTimers()))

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
        const f = [C.isPassive(db.getMessageById(row.id)!), C.hasWakingUnread(db, m)]
        expect([...f, Q.hasPendingFollowUpMail(db, [m], [])], name).toEqual([false, true, true])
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
    const unread = db.getUndeliveredUnreadMessages(MAILBOX).map((m) => m.id)
    expect([chat.handed(), unread]).toEqual([[], [p1.id, p2.id]])
    ;[chat.idle, chat.queues] = [false, true]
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
    const rBase = { mailbox_handle: rMbx, session_id: SESSION, minted_at_ms: Date.now() }
    const rsv = (message_id: string, operation_id: string) =>
      db.reserveStructuredMailSend({ ...rBase, message_id, operation_id })
    const [aP, aW] = [addP('ap', { to: rMbx }), add('aw', 'question', { to: rMbx })]
    const [mP, mW] = [addP('mp', { to: rMbx }), add('mw', 'question', { to: rMbx })]
    db.markAsDelivered([aW.id, mP.id, mW.id], rMbx)
    rsv(aP.id, 'op-ap')
    await runLane(rLane, rMbx)
    expect([rChat.handed(), parked(aP.id)]).toEqual([[], [0, null, 0]])
    db.markAsUndelivered([aW.id])
    await runLane(rLane, rMbx)
    ;[mP, mW].forEach((m) => rsv(m.id, 'op-mix'))
    await runLane(rLane, rMbx)
    expect(rChat.handed()).toEqual([
      [aP.id, aW.id],
      [mP.id, mW.id]
    ])
    // Full-page (55 passive rows) waking-overlap never loops indefinitely and delivers the waking row.
    const [fMbx, fChat] = [mbx(45), createChat()]
    bulk(fMbx, 0, 55)
    let fWake = ''
    fChat.setOnCanJoin(() => (fWake ||= add('f-wake', 'question', { to: fMbx }).id))
    await runLane(lane(fChat, fMbx), fMbx)
    const flat = fChat.handed().flat()
    expect([flat.length, flat.includes(fWake)]).toEqual([56, true])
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
    ;[runA.id, runB.id].forEach((id) => db.rememberRunCoordinatorHandle(id, detached))
    const parkedB = addP('parked-B', { to: mB, runId: runB.id })
    const laneB = lane(chat, mB)
    const ownerDeps = {
      getDb: () => db,
      getTerminal: nil,
      getTerminalProcessIncarnation: nil,
      onRoutedMessageTypes: noop,
      onForeignMailboxRouted: (m: string, t: string) => coord.notifyRoutedMailbox(m, t)
    }
    const coord = new OrchestrationMailboxNotificationCoordinator<{
      typeFilter: string[] | undefined
    }>({
      mailboxOwner: new OrchestrationMailboxOwner(ownerDeps),
      pointerDelivery: { deliverForHandle: noop, deliver: noop, retirePty: noop },
      structuredPointerDelivery: laneB,
      getDb: () => db,
      getTerminalForHandle: nil,
      getPaneKeyForHandle: () => undefined,
      getMessageWaiters: () => undefined,
      hasTerminalHandle: no,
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
    const [heldQ, p0] = [add('held', 'question', { to: wMbx }), addP('p0', { to: wMbx })]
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
    const sRes = [scanPassiveUnread(db, sMbx, cur, []).waking, C.hasWakingUnread(db, sMbx, [], cur)]
    expect([...sRes, wake.sequence > cur]).toEqual([true, true, true])
  })

  it('55+ parked passive rows never stall question-reconcile or hide waking row #56', () => {
    const taker = `session:${SESSION}`
    const from = 'orca_session_id:asker'
    const message = { from, to: MAILBOX, subject: 'q', type: 'question' as const }
    const bot = { fromBotId: 'asker', toBotId: 'docs', purpose: 'question' as const, depth: 1 }
    const admitted = db.admitBotRequest({ ...bot, rootKey: 'root-p55', record: '{}', message })
    const qId = admitted.kind === 'sent' ? admitted.message.id : ''
    expect(admitted.kind).toBe('sent')
    db.markAsRead([qId], { kind: 'session', sessionId: SESSION })
    bulk(MAILBOX, 0, 55)
    const woke = () => [
      C.hasWakingUnread(db, MAILBOX),
      Q.hasPendingFollowUpMail(db, [MAILBOX], []),
      Q.hasDeliverableFollowUpMail(db, [MAILBOX], [])
    ]
    const facts = { running: no, mailboxes: () => [MAILBOX], handingOver: no, dispatchParty: nil }
    expect(woke()).toEqual([false, false, false])
    const told = Q.reconcileQuestions(db, facts, () => 'told', taker)
    expect(told).toEqual([{ messageId: qId, taker, kind: 'bot' }])
    add('wake #56', 'question', { payload: '{"botRequest":{"kind":"question"}}' })
    expect(woke()).toEqual([true, true, true])
  })

  it('real host parks behind failedTurn/prompt, joins steerable turn, skips queue-only, and aborts on beforeRun, post-admitted, post-claim, and waking-overlap races', async () => {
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
      const [gen, events] = [sessions.get(SESSION)?.child?.generation, rig.providerEvents()]
      const sink = providerTimelineSink(events)
      if (!gen || !sink) {
        throw new Error('expected attached provider')
      }
      const logger = recordingStructuredAgentSessionLogger().logger
      const fail = (r: string) => {
        throw new Error(r)
      }
      const acpBase = { sink, sessionId: SESSION, agent: 'codex' as const, agentName: 'Bot' }
      const acpRest = { generation: gen, providerSessionId: 't', dialect: OPENCODE_ACP_DIALECT }
      acp = new AcpStructuredLane({
        ...acpBase,
        ...acpRest,
        logger,
        onInputAccepted: noop,
        onFailed: fail
      })
      const hooks: Partial<Record<'beforeRun' | 'admitted', () => Promise<void>>> = {}
      const origSend = rig.host.send.bind(rig.host)
      const wrap = (k: 'beforeRun' | 'admitted', fn?: () => unknown) => async () => {
        await fn?.()
        const h = hooks[k]
        hooks[k] = undefined
        await h?.()
      }
      rig.host.send = (c, p) => {
        const beforeRun = wrap('beforeRun', p.beforeRun)
        return origSend(c, { ...p, beforeRun, admitted: wrap('admitted', p.admitted) })
      }
      const pointerHost = createStructuredMailboxPointerHost()
      const delivery = makeLane(pointerHost)
      const deliverOnce = () =>
        new Promise<void>((r) => delivery.deliverForHandle(MAILBOX, undefined, r))
      let tick = 0
      const apply = async (ev: Parameters<AcpStructuredLane['apply']>[0]) => {
        acp!.apply(ev)
        await sink.written?.()
      }
      const endTurn = (turn: string, outcome: 'success' | 'failure') =>
        apply([{ type: 'turn.end', turn, state: 'completed', outcome, at: Date.now() + ++tick }])
      const openTurn = async (turn: string, key: string) => {
        await rig.settleAccepted(await rig.workingSend(), key)
        await apply([{ type: 'turn.open', turn, at: Date.now() + ++tick }])
      }
      const setApproval = async (ok: boolean) => {
        const scope = { turnScope: J.AGENT_JOURNAL_THREAD_SCOPE }
        events.appendItem(APPROVAL_KEY, approvalItem(ok), scope)
        await rig.host.flushStreamedEvents(SESSION)
      }
      const expectJoined = async (idx: number, ids: string[], key: string) => {
        await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(idx + 1))
        const call = rig.dispatch.mock.calls[idx]![0]
        const got = orchestrationMailNotice(call.body.from)?.messages.map((m) => m.messageId)
        expect(got).toEqual(ids)
        await rig.settleAccepted(call.clientMessageId, key)
        const allRead = () => ids.every((id) => db.getMessageById(id)?.read === 1)
        await eventually(() => expect(allRead()).toBe(true))
      }
      const sendP = async (s: string) => {
        const id = addP(s).id
        await deliverOnce()
        return id
      }
      const calls = () => rig.dispatch.mock.calls

      await apply([{ type: 'turn.open', turn: 'f', at: Date.now() }])
      await endTurn('f', 'failure')
      const first = await sendP('s1')
      await setApproval(false)
      const second = await sendP('s2')
      expect([calls().length, await rig.drafts()]).toEqual([0, []])
      await setApproval(true)
      await openTurn('owner-turn', 'owner-msg-1')
      await expectJoined(1, [first, second], 'mail-msg-1')
      rig.adapter.steeringMode = () => 'queue'
      const third = await sendP('s3')
      expect([calls().length, await rig.drafts()]).toEqual([2, []])
      // Before-commit race: turn ends after beforeRun, before journal write commits.
      rig.adapter.steeringMode = () => 'inject'
      hooks.beforeRun = () => endTurn('owner-turn', 'success')
      await deliverOnce()
      expect([calls().length, await rig.drafts(), parked(third)]).toEqual([2, [], [0, null, 0]])
      await openTurn('owner-turn-2', 'owner-msg-2')
      await expectJoined(3, [third], 'mail-msg-2')
      expect(calls()[3]![0].liveTurnId).toBe('p:t:owner-turn-2')
      // Post-admitted / pre-claim race: turn ends after card admission, before queue claim.
      hooks.admitted = () => endTurn('owner-turn-2', 'success')
      const fourth = await sendP('s4')
      const settled = async (id: string) => [await rig.drafts(), parked(id)]
      await eventually(async () => expect(await settled(fourth)).toEqual([[], [0, null, 0]]))
      expect(calls()).toHaveLength(4)
      const wakeAfter = add('wake', 'question').id
      delivery.deliverForHandle(MAILBOX)
      await expectJoined(4, [fourth, wakeAfter], 'mail-msg-3')
      // Post-claim / pre-handover race: turn ends in onMessageAdmitted on joinsRunningTurn.
      let endOnJoin: string | null = 'owner-turn-3'
      const origAdmit = rig.host.deps.onMessageAdmitted
      rig.host.deps.onMessageAdmitted = (msg) => {
        origAdmit?.(msg)
        if (msg.joinsRunningTurn && endOnJoin) {
          const turn = endOnJoin
          endOnJoin = null
          void endTurn(turn, 'success')
        }
      }
      await openTurn('owner-turn-3', 'owner-msg-3')
      const fifth = await sendP('s5')
      await eventually(async () =>
        expect([endOnJoin, ...(await settled(fifth))]).toEqual([null, [], [0, null, 0]])
      )
      expect(calls()).toHaveLength(6)
      expect((await rig.host.currentWork(SESSION))?.activeTurnId()).toBeNull()
      const wake2 = add('wake2', 'question').id
      delivery.deliverForHandle(MAILBOX)
      await expectJoined(6, [fifth, wake2], 'mail-msg-4')
      // Waking-overlap race: waking question arrives during async canJoinTurn=false right after turn end.
      await openTurn('owner-turn-4', 'owner-msg-4')
      let [overlap, wake3] = [false, '']
      const origJoin = pointerHost.canJoinTurn!
      pointerHost.canJoinTurn = async (id) => {
        const ok = await origJoin(id)
        if (!ok && endOnJoin === null && !overlap) {
          ;[overlap, wake3] = [true, add('wake3', 'question').id]
          delivery.deliverForHandle(MAILBOX)
        }
        return ok
      }
      endOnJoin = 'owner-turn-4'
      const sixth = await sendP('s6')
      await eventually(() => expect(overlap).toBe(true))
      await expectJoined(8, [sixth, wake3], 'mail-msg-5')
      expect([calls().length, calls()[8]![0].liveTurnId]).toEqual([9, undefined])
    } finally {
      acp?.dispose()
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  })
})
