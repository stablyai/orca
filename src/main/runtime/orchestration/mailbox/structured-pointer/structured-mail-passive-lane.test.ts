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
import { OrchestrationStructuredMailboxPointerDelivery as Dlv } from './structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from './structured-mailbox-pointer-host'
import { OrchestrationMailboxOwner as Owner } from '../routing/mailbox-owner'
import { OrchestrationMailboxNotificationCoordinator as Coord } from '../notifications/mailbox-notification-coordinator'
import * as C from '../structured-mail/structured-mail-coalesce'
import { scanPassiveUnread } from '../../db/messages/undelivered-inbox-query'
import * as Q from '../questions/question-reconcile'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as R from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import * as H from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

const sid = (n: number) =>
  testOrcaSessionId(`00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
const mbx = (n: number) => `orca_session_id:${sid(n)}`
const [SESSION, MAILBOX, WAIT] = [sid(11), mbx(11), C.STRUCTURED_MAIL_COALESCE_MS]
const PASSIVE = '{"botRequest":{"kind":"status"},"passive":true}'
const ITEM_MAIL = { from: BOT_ITEM_MAIL_SENDER, orcaAuthored: 'item-mail' as const }
const [noop, nil, no, undef] = [() => {}, () => null, () => false, () => undefined]
const idsOf = (b: J.AgentJournalMessageItem) =>
  orchestrationMailNotice(b.from)?.messages.map((m) => m.messageId) ?? []
type Extra = Partial<Parameters<OrchestrationDb['insertMessage']>[0]>
type Card = { body: J.AgentJournalMessageItem; state: 'accepted' | 'waiting' }
function createChat() {
  const [cards, watchers] = [new Map<string, Card>(), new Set<() => void>()]
  const waiters = new Set<{ typeFilter: string[] | undefined }>()
  const obs = async (_: string, op: string): Promise<StructuredSendAnswer> =>
    cards.has(op) ? { kind: cards.get(op)!.state } : { kind: 'absent' }
  const c = { idle: true, queues: false, canJoinTurn: false, onCanJoin: noop, onSend: noop }
  const send: StructuredMailboxPointerHost['send'] = async (i) => {
    c.onSend()
    if (!i.stillOwed()) {
      return { kind: 'obsolete' }
    }
    const state = cards.get(i.operationId)?.state ?? (c.queues ? 'waiting' : 'accepted')
    cards.set(i.operationId, { body: i.body, state })
    i.admitted?.()
    return state === 'waiting' ? { kind: 'queued' } : { kind: 'sent', state: 'accepted' }
  }
  const base = { send, observe: obs, wakeQueue: noop, withdraw: obs, currentFence: () => 1 }
  const watchJournal = (_s: string, fn: () => void) => (watchers.add(fn), () => watchers.delete(fn))
  const waitingCard = async (_s: string, op: string) => cards.get(op)?.state === 'waiting'
  const host = (min = false): StructuredMailboxPointerHost => {
    const join = min ? undefined : async () => (c.onCanJoin(), c.canJoinTurn)
    const idle = min ? undefined : async () => c.idle
    return { ...base, waitingCard, watchJournal, idle, canJoinTurn: join }
  }
  const notify = () => watchers.forEach((w) => w())
  const handed = () => [...cards.values()].map((v) => idsOf(v.body))
  return Object.assign(c, { waiters, notify, handed, host })
}
type TestChat = ReturnType<typeof createChat>

const drain = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 8; i++) {
    await new Promise<void>((r) => setImmediate(r)).then(() => vi.advanceTimersByTimeAsync(0))
  }
}

describe('structured mail wake-by-default passive lane', () => {
  let db: OrchestrationDb
  let chat: TestChat
  const makeLane = (host: StructuredMailboxPointerHost, m = MAILBOX, w?: TestChat['waiters']) => {
    const d1 = { getDb: () => db, getMessageWaiters: () => w, mailboxEnded: no, host }
    const [custody, cli] = [() => 'elsewhere' as const, () => 'orca' as const]
    const target = (h: string) => (h === m ? { sessionId: SESSION, dispatchId: null } : null)
    const d2 = { unresolvedCustody: custody, getCliCommand: cli, resolveStructuredTarget: target }
    const senderSnapshot = () => ({ name: 'peer', agent: null })
    return new Dlv({ ...d1, ...d2, senderSnapshot })
  }
  type Lane = ReturnType<typeof makeLane>
  const lane = (c = chat, m = MAILBOX, min = false) => makeLane(c.host(min), m, c.waiters)
  const box = (n: number, m = mbx(n), c = createChat()) => [m, c, lane(c, m)] as const
  const run = (l: Lane, m: string, ms = 0) => (l.deliverForHandle(m), drain(ms))
  const out = async (l: Lane, m: string, c: TestChat, ms = 0) => (await run(l, m, ms), c.handed())
  const rsvN = (id: string) => db.getStructuredMailSendsForMessages([id]).length
  const parked = (id: string, r = db.getMessageById(id)) => [r?.read, r?.delivered_at, rsvN(id)]
  const unread = (m = MAILBOX) => db.getUndeliveredUnreadMessages(m, undefined, { limit: 60 })
  const add = (s: string, type: MessageType = 'status', x?: Extra) =>
    db.insertMessage({ from: 'orca_session_id:peer', to: MAILBOX, subject: s, body: s, type, ...x })
  const addP = (s: string, x?: Extra) =>
    add(s, 'status', { payload: PASSIVE, orcaAuthored: 'bot-request', ...x })
  const addItemP = (s: string, to = MAILBOX) =>
    add(s, 'status', { to, ...ITEM_MAIL, payload: '{"passive":true}' })
  const markRead = (ids: string[]) => db.markAsRead(ids, { kind: 'session', sessionId: SESSION })
  const bulk = (to: string, from: number, n: number) => {
    let seq = 0
    db.db.exec('BEGIN')
    for (let i = from; i < n; i++) {
      seq = addP(`p-${i}`, { to }).sequence
    }
    return (db.db.exec('COMMIT'), seq)
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    ;[db, chat] = [new OrchestrationDb(':memory:'), createChat()]
  })
  afterEach(() => (db.close(), vi.useRealTimers()))

  it('strips forged passive:true, rejects pre-upgrade caller payloads, and wakes every non-passive kind', async () => {
    const forged = add('forged', 'status', { payload: '{"passive":true,"keep":"yes"}' })
    expect([C.isPassive(forged), JSON.parse(forged.payload!)]).toEqual([false, { keep: 'yes' }])
    expect(await out(lane(), MAILBOX, chat, WAIT)).toEqual([[forged.id]])
    type Case = [string, MessageType, Extra?, number?, string?]
    const side: Extra = { from: BOT_SIDE_CHAT_NOTICE_SENDER, orcaAuthored: 'side-chat-notice' }
    const kinds: MessageType[] = ['question', 'handoff', 'worker_done', 'escalation']
    const cases: Case[] = [
      ['pre-q', 'question', undefined, 0, '{"passive":true}'],
      ['pre-h', 'handoff', undefined, 0, '{"passive":true}'],
      ['pre-s', 'status', undefined, WAIT, '{"passive":true}'],
      ...kinds.map((t): Case => [t, t]),
      ['hi-s', 'status', { priority: 'high' }, 0, PASSIVE],
      ['reply_to', 'status', { replyTo: 'msg_orig' }],
      ['side-chat', 'status', side],
      ['orca notice', 'status', { from: 'orca:bot-request' }],
      ['item mail', 'status', ITEM_MAIL],
      ['unmarked FYI', 'status', undefined, WAIT]
    ]
    for (const [i, [name, type, extra, waitMs, raw]] of cases.entries()) {
      const [m, c, l] = box(100 + i)
      const row = add(name, type, { to: m, ...extra })
      if (raw) {
        db.db.prepare('UPDATE messages SET payload = ? WHERE id = ?').run(raw, row.id)
        const f = [C.isPassive(db.getMessageById(row.id)!), C.hasWakingUnread(db, m)]
        expect([...f, Q.hasPendingFollowUpMail(db, [m], [])], name).toEqual([false, true, true])
      }
      expect(await out(l, m, c, waitMs ?? 0), name).toEqual([[row.id]])
    }
    expect(C.isPassive(addItemP('item-p'))).toBe(true)
  })

  it('parks passive mail, releases absent recovery, keeps mixed cards, folds, joins turns, guards page/fold stale wakes, and skips dispatch', async () => {
    const delivery = lane()
    const [p1, p2] = [addP('s1'), addP('s2')]
    expect(C.isPassive(p1)).toBe(true)
    const pOut = await out(delivery, MAILBOX, chat, 60 * 60_000)
    expect([pOut, unread().map((m) => m.id)]).toEqual([[], [p1.id, p2.id]])
    ;[chat.idle, chat.queues] = [false, true]
    await (chat.notify(), drain())
    expect(chat.handed()).toEqual([])
    chat.queues = false
    const wake = add('review', 'question')
    await run(delivery, MAILBOX)
    const p3 = addP('s3')
    expect(await out(delivery, MAILBOX, chat)).toEqual([[p1.id, p2.id, wake.id]])
    delivery.forgetSession(SESSION)
    await ((chat.canJoinTurn = true), run(delivery, MAILBOX))
    const disp = addP('dispatch', { to: 'dispatch:ctx_1' })
    const dOut = await out(lane(chat, 'dispatch:ctx_1'), 'dispatch:ctx_1', chat)
    expect(dOut).toEqual([[p1.id, p2.id, wake.id], [p3.id], [disp.id]])
    const [minChat, minMsg] = [createChat(), addP('minimal')]
    expect(await out(lane(minChat, MAILBOX, true), MAILBOX, minChat)).toEqual([[minMsg.id]])
    const [rMbx, rChat, rLane] = box(44)
    const rBase = { mailbox_handle: rMbx, session_id: SESSION, minted_at_ms: Date.now() }
    const rsv = (message_id: string, operation_id: string) =>
      db.reserveStructuredMailSend({ ...rBase, message_id, operation_id })
    const [aP, aW] = [addP('ap', { to: rMbx }), add('aw', 'question', { to: rMbx })]
    const [mP, mW] = [addP('mp', { to: rMbx }), add('mw', 'question', { to: rMbx })]
    db.markAsDelivered([aW.id, mP.id, mW.id], rMbx)
    rsv(aP.id, 'op-ap')
    expect([await out(rLane, rMbx, rChat), parked(aP.id)]).toEqual([[], [0, null, 0]])
    db.markAsUndelivered([aW.id])
    await run(rLane, rMbx)
    ;[mP, mW].forEach((m) => rsv(m.id, 'op-mix'))
    const rOut = (await out(rLane, rMbx, rChat)).map((x) => x.join())
    expect(rOut).toEqual([`${aP.id},${aW.id}`, `${mP.id},${mW.id}`])
    const [fMbx, fChat, fLane] = box(45)
    bulk(fMbx, 0, 55)
    let fWake = ''
    fChat.onCanJoin = () => (fWake ||= add('f-wake', 'question', { to: fMbx }).id)
    const fOut = await out(fLane, fMbx, fChat)
    expect([fOut.map((c) => c.length), fOut.flat().includes(fWake)]).toEqual([[50, 6], true])
    const foldBox = (n: number, [m, c, l] = box(n)) =>
      [m, c, l, addItemP('p', m), add('q', 'question', { to: m })] as const
    const [okMbx, okChat, okLane, okP, okQ] = foldBox(46)
    expect(await out(okLane, okMbx, okChat)).toEqual([[okP.id], [okQ.id]])
    const [stMbx, stChat, stLane, stP, stQ] = foldBox(47)
    let took = 0
    stChat.onSend = () => (took++ ? undefined : markRead([stQ.id]))
    const stOut = await out(stLane, stMbx, stChat)
    expect([stOut, took > 0, parked(stP.id)]).toEqual([[], true, [0, null, 0]])
    const stQ2 = add('st-q2', 'question', { to: stMbx })
    expect(await out(stLane, stMbx, stChat)).toEqual([[stP.id], [stQ2.id]])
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
    const [parkedB, laneB] = [addP('parked-B', { to: mB, runId: runB.id }), lane(chat, mB)]
    const oA = { getDb: () => db, getTerminal: nil, getTerminalProcessIncarnation: nil }
    const onForeignMailboxRouted = (m: string, t: string) => coord.notifyRoutedMailbox(m, t)
    const mailboxOwner = new Owner({ ...oA, onRoutedMessageTypes: noop, onForeignMailboxRouted })
    const pty = { deliverForHandle: noop, deliver: noop, retirePty: noop }
    const c1 = { mailboxOwner, pointerDelivery: pty, structuredPointerDelivery: laneB }
    const c2 = { getDb: () => db, getTerminalForHandle: nil, getPaneKeyForHandle: undef }
    const c3 = { getMessageWaiters: undef, hasTerminalHandle: no, resolveMessageWaiters: noop }
    const deliverForHandle = (h: string, r?: ReadonlySet<string>) => coord.deliverForHandle(h, r)
    const notifyMessageArrived = (h: string, t: string) => coord.notifyMessageArrived(h, t)
    const c4 = { deliverForHandle, notifyMessageArrived }
    type W = { typeFilter: string[] | undefined }
    const coord = new Coord<W>({ ...c1, ...c2, ...c3, ...c4 })
    expect(await out(laneB, mB, chat)).toEqual([])
    await (coord.notifyMessageArrived(detached, 'question'), drain())
    expect(chat.handed()).toEqual([[q51.id, parkedB.id]])
    const scan = (m: string, after: number, ex: string[]) => scanPassiveUnread(db, m, after, ex)
    const bench = (m: string, targets: number[], ex: string[], fromSeq?: number) => {
      let [n, cur] = [0, 0]
      for (const target of targets) {
        ;[cur, n] = [bulk(m, n, target), target]
        if (fromSeq !== undefined) {
          expect(scan(m, fromSeq, ex).through).toBe(cur)
        }
        const t0 = performance.now()
        for (let i = 0; i < 50; i++) {
          expect(scan(m, cur, ex)).toEqual({ waking: false, through: cur })
        }
        expect((performance.now() - t0) / 50).toBeLessThan(1)
      }
      return cur
    }
    const [wMbx, wChat, wLane] = box(22)
    const waiter = { typeFilter: ['question'] }
    wChat.waiters.add(waiter)
    const [heldQ, p0] = [add('held', 'question', { to: wMbx }), addP('p0', { to: wMbx })]
    await run(wLane, wMbx)
    bench(wMbx, [100, 1_000], ['question'], p0.sequence)
    expect(await out(wLane, wMbx, wChat)).toEqual([])
    wChat.waiters.delete(waiter)
    expect((await out(wLane, wMbx, wChat))[0]?.[0]).toBe(heldQ.id)
    const sMbx = mbx(33)
    const cur = bench(sMbx, [100, 1_000, 10_000], [])
    expect(C.hasWakingUnread(db, sMbx, [], cur)).toBe(false)
    const wake = add('wake', 'question', { to: sMbx })
    const sRes = [scan(sMbx, cur, []).waking, C.hasWakingUnread(db, sMbx, [], cur)]
    expect([...sRes, wake.sequence > cur]).toEqual([true, true, true])
  })

  it('55+ parked passive rows never stall question-reconcile or hide waking row #56', () => {
    const [taker, from, M] = [`session:${SESSION}`, 'orca_session_id:asker', [MAILBOX]]
    const bot = { fromBotId: 'asker', toBotId: 'docs', purpose: 'question' as const, depth: 1 }
    const message = { from, to: MAILBOX, subject: 'q', type: 'question' as const }
    const admitted = db.admitBotRequest({ ...bot, rootKey: 'root-p55', record: '{}', message })
    const qId = admitted.kind === 'sent' ? admitted.message.id : ''
    expect(admitted.kind).toBe('sent')
    markRead([qId])
    bulk(MAILBOX, 0, 55)
    const [hW, hP, hD] = [C.hasWakingUnread, Q.hasPendingFollowUpMail, Q.hasDeliverableFollowUpMail]
    const woke = () => [hW(db, MAILBOX), hP(db, M, []), hD(db, M, [])]
    const facts = { running: no, mailboxes: () => M, handingOver: no, dispatchParty: nil }
    expect(woke()).toEqual([false, false, false])
    const rec = Q.reconcileQuestions(db, facts, () => 'told', taker)
    expect(rec).toEqual([{ messageId: qId, taker, kind: 'bot' }])
    add('wake #56', 'question', { payload: '{"botRequest":{"kind":"question"}}' })
    expect(woke()).toEqual([true, true, true])
  })

  it('real host parks behind failedTurn/prompt, joins steerable turn, skips queue-only, and aborts on all turn-end and stale-wake races', async () => {
    vi.useRealTimers()
      .useFakeTimers({ toFake: ['Date'] })
      .setSystemTime(H.HOST_TEST_NOW)
    const rig = await R.createQueuedMessageTestRig({ sessionId: SESSION })
    let acp: AcpStructuredLane | undefined
    try {
      setStructuredAgentSessionHost(rig.host)
      await rig.store.setSessionTabVisibility(SESSION, true)
      const { sessions } = rig.host.collaboratorsForTests()
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      const [gen, events] = [sessions.get(SESSION)!.child!.generation!, rig.providerEvents()]
      const sink = providerTimelineSink(events)!
      const logger = recordingStructuredAgentSessionLogger().logger
      const a1 = { sink, sessionId: SESSION, agent: 'codex' as const, agentName: 'Bot', logger }
      const a2 = { generation: gen, providerSessionId: 't', dialect: OPENCODE_ACP_DIALECT }
      acp = new AcpStructuredLane({ ...a1, ...a2, onInputAccepted: noop, onFailed: expect.fail })
      const hooks: Partial<Record<'beforeRun' | 'admitted', () => unknown>> = {}
      const origSend = rig.host.send.bind(rig.host)
      const wrap = (k: 'beforeRun' | 'admitted', fn?: () => unknown) => async () => {
        await fn?.()
        const h = hooks[k]
        await ((hooks[k] = undefined), h?.())
      }
      rig.host.send = (c, p) => {
        const [beforeRun, admitted] = [wrap('beforeRun', p.beforeRun), wrap('admitted', p.admitted)]
        return origSend(c, { ...p, beforeRun, admitted })
      }
      const pointerHost = createStructuredMailboxPointerHost()
      const dlv = makeLane(pointerHost)
      const once = () => new Promise<void>((r) => dlv.deliverForHandle(MAILBOX, undefined, r))
      let tick = 0
      const apply = (ev: Parameters<AcpStructuredLane['apply']>[0]) => (
        acp!.apply(ev),
        sink.written?.()
      )
      const endTurn = (turn: string, outcome: 'success' | 'failure') =>
        apply([{ type: 'turn.end', turn, state: 'completed', outcome, at: Date.now() + ++tick }])
      const openTurn = async (turn: string, key: string) => {
        await rig.settleAccepted(await rig.workingSend(), key)
        await apply([{ type: 'turn.open', turn, at: Date.now() + ++tick }])
      }
      const setApproval = async (ok: boolean) => {
        const key = { provider: 'codex' as const, threadId: 't', turnId: 'f', ordinal: 1 }
        const r1 = { state: 'resolved', selectedOptionId: 'yes', resolvedBy: 'user' } as const
        const r0 = { state: 'pending', selectedOptionId: null, resolvedBy: null } as const
        const resolution = ok ? { ...r1, resolvedAt: Date.now() } : { ...r0, resolvedAt: null }
        const b = { kind: 'approval' as const, title: 'Run?', detail: null }
        const item = { ...b, options: [{ id: 'yes', label: 'Allow' }], resolution }
        events.appendItem(key, item, { turnScope: J.AGENT_JOURNAL_THREAD_SCOPE })
        await rig.host.flushStreamedEvents(SESSION)
      }
      const expectJoined = async (idx: number, ids: string[], key: string) => {
        await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(idx + 1))
        const call = rig.dispatch.mock.calls[idx]![0]
        expect(idsOf(call.body)).toEqual(ids)
        await rig.settleAccepted(call.clientMessageId, key)
        await eventually(() =>
          expect(ids.every((id) => db.getMessageById(id)?.read === 1)).toBe(true)
        )
      }
      const sendP = async (s: string, id = addP(s).id) => (await once(), id)
      const sendQ = (s: string, id = add(s, 'question').id) => (dlv.deliverForHandle(MAILBOX), id)
      const calls = () => rig.dispatch.mock.calls
      const settled = async (id: string) => [await rig.drafts(), parked(id)]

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
      rig.adapter.steeringMode = () => 'inject'
      hooks.beforeRun = () => endTurn('owner-turn', 'success')
      await once()
      expect([calls().length, ...(await settled(third))]).toEqual([2, [], [0, null, 0]])
      await openTurn('owner-turn-2', 'owner-msg-2')
      await expectJoined(3, [third], 'mail-msg-2')
      expect(calls()[3]![0].liveTurnId).toBe('p:t:owner-turn-2')
      hooks.admitted = () => endTurn('owner-turn-2', 'success')
      const fourth = await sendP('s4')
      await eventually(async () => expect(await settled(fourth)).toEqual([[], [0, null, 0]]))
      expect(calls()).toHaveLength(4)
      await expectJoined(4, [fourth, sendQ('wake')], 'mail-msg-3')
      let endOnJoin: string | null = 'owner-turn-3'
      const origAdmit = rig.host.deps.onMessageAdmitted
      rig.host.deps.onMessageAdmitted = (msg) => {
        origAdmit?.(msg)
        if (msg.joinsRunningTurn && endOnJoin) {
          void endTurn(endOnJoin, 'success')
          endOnJoin = null
        }
      }
      await openTurn('owner-turn-3', 'owner-msg-3')
      const fifth = await sendP('s5')
      const s5 = async () => [endOnJoin, ...(await settled(fifth))]
      await eventually(async () => expect(await s5()).toEqual([null, [], [0, null, 0]]))
      expect([calls().length, (await rig.host.currentWork(SESSION))?.activeTurnId()]).toEqual([
        6,
        null
      ])
      await expectJoined(6, [fifth, sendQ('wake2')], 'mail-msg-4')
      await openTurn('owner-turn-4', 'owner-msg-4')
      let [overlap, wake3] = [false, '']
      const origJoin = pointerHost.canJoinTurn!
      pointerHost.canJoinTurn = async (id) => {
        const ok = await origJoin(id)
        if (!ok && endOnJoin === null && !overlap) {
          ;[overlap, wake3] = [true, sendQ('wake3')]
        }
        return ok
      }
      endOnJoin = 'owner-turn-4'
      const sixth = await sendP('s6')
      await eventually(() => expect(overlap).toBe(true))
      await expectJoined(8, [sixth, wake3], 'mail-msg-5')
      expect([calls().length, calls()[8]![0].liveTurnId]).toEqual([9, undefined])
      // Page-boundary stale-wake race: 55 passive rows + wake4 taken at pointerHost.send -> 0 idle dispatches.
      let [tookWake, wake4] = [false, '']
      const origPtrSend = pointerHost.send.bind(pointerHost)
      pointerHost.send = async (input) => {
        if (!tookWake && wake4) {
          tookWake = true
          markRead([wake4])
          expect([input.passiveOnly, input.stillOwed()]).toEqual([false, false])
        }
        return origPtrSend(input)
      }
      bulk(MAILBOX, 0, 55)
      wake4 = add('wake4', 'question').id
      await once()
      await eventually(() => expect(tookWake).toBe(true))
      await once()
      const [left, sends] = [unread().length, db.getStructuredMailSends(MAILBOX).length]
      const read4 = db.getMessageById(wake4)?.read
      expect([calls().length, await rig.drafts(), left, sends, read4]).toEqual([9, [], 55, 0, 1])
      markRead(unread().map((m) => m.id))
      await openTurn('owner-turn-5', 'owner-msg-5')
      let held = { messageId: '', fingerprint: '' }
      hooks.admitted = async () => {
        const c = (await rig.journal().queuedMessages.list()).at(-1)!
        held = { messageId: c.messageId, fingerprint: c.fingerprint }
        await rig.journal().queuedMessages.editLeases.acquire({ callerKey: 'c', editId: 'e' }, held)
      }
      await sendP('s-edit')
      await endTurn('owner-turn-5', 'success')
      const f = { messageId: held.messageId, expectedBodyFingerprint: held.fingerprint, text: 'ed' }
      const envelope = rig.envelope(f, 'agentSession.queuedMessageUpdate', H.hostTestOperationId())
      const uRes = await rig.host.queuedMessageUpdate(R.QUEUED_RIG_CALLER, { ...f, envelope })
      expect(uRes).toMatchObject({ ok: true, value: { status: 'updated' } })
      await eventually(() => expect(calls()).toHaveLength(11))
      const ed = calls()[10]![0].body
      expect([ed.blocks, ed.from]).toEqual([[{ type: 'text', text: 'ed' }], undefined])
    } finally {
      acp?.dispose()
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  })
})
