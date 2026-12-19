// End-to-end producer & regression proof through real orchestration.send, commentAsMaker, and --on peer-mail.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { BOT_QUIET_MARKER } from '../../../../../../shared/bot-quiet-result'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationStructuredMailboxPointerDelivery as Dlv } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import * as C from '../../../../orchestration/mailbox/structured-mail/structured-mail-coalesce'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import * as F from './bot-recipient.test-fixture'
import { commentAsMaker } from '../../bots-items-maker-comment'
import { deliverPeerMailToBot } from '../federation/peer-mail-bot-delivery'
import { storePeerMailForAgent } from '../federation/peer-mail-agent-store'

const { isPassive, STRUCTURED_MAIL_COALESCE_MS: WAIT } = C
const PLAIN = testOrcaSessionId('99999999-9999-4999-8999-999999999999')
const { fx, take } = vi.hoisted(() => ({
  fx: () => import('./bot-recipient.test-fixture'),
  take: async (_r: unknown, _b: unknown, sessionId: string) => ({ title: null, sessionId })
}))
vi.mock('../../bots-chats', async (o) => ({ ...(await o<object>()), botChatTakingMail: take }))
vi.mock('../../../../../bots/bot-session-tabs', async () => (await fx()).botSessionTabsMock)
vi.mock('../../../../../bots/bot-chat-session', async () => (await fx()).botChatSessionMock)
vi.mock('../../../../../bots/bot-chat-mail-hold', async () => (await fx()).botChatMailHoldMock)
vi.mock('../../../../../bots/bot-chat-status-line', async () => (await fx()).botChatStatusLineMock)
vi.mock('./recipient-routing', async (o) => (await fx()).recipientRoutingMock(await o()))

function receiptOf(raw: unknown): { id: string; next?: string } {
  const o = raw && typeof raw === 'object' ? raw : null
  const m = o && 'message' in o && o.message && typeof o.message === 'object' ? o.message : null
  if (!m || !('id' in m) || typeof m.id !== 'string') {
    throw new Error('expected send receipt')
  }
  return { id: m.id, next: 'next' in o! && typeof o.next === 'string' ? o.next : undefined }
}

describe('wake-by-default producer & regression paths', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof F.setupBotMail>
  let items: BotItemsStore
  const idle = async (s: string, ms = WAIT, m = `orca_session_id:${s}`) => {
    const cards = new Map<string, AgentJournalMessageItem>()
    const [noop, no, undef] = [() => {}, () => false, () => undefined]
    const obs = async (_: string, op: string) =>
      ({ kind: cards.has(op) ? 'accepted' : 'absent' }) as const
    const ok = { kind: 'sent', state: 'accepted' } as const
    const h1 = { observe: obs, wakeQueue: noop, withdraw: obs, currentFence: () => 1 }
    const h2 = { idle: async () => true, canJoinTurn: async () => false, watchJournal: () => noop }
    const d1 = { getDb: () => mail.db, getMessageWaiters: undef, mailboxEnded: no }
    const [custody, cli] = [() => 'elsewhere' as const, () => 'orca' as const]
    const target = (h: string) => (h === m ? { sessionId: s, dispatchId: null } : null)
    const snap = () => ({ name: 's', agent: null })
    const d2 = { unresolvedCustody: custody, getCliCommand: cli, resolveStructuredTarget: target }
    type Host = ConstructorParameters<typeof Dlv>[0]['host']
    const sendCard: Host['send'] = async (i) =>
      i.stillOwed() ? (cards.set(i.operationId, i.body), i.admitted?.(), ok) : { kind: 'obsolete' }
    const host: Host = { ...h1, ...h2, send: sendCard }
    new Dlv({ ...d1, ...d2, senderSnapshot: snap, host }).deliverForHandle(m)
    await vi.advanceTimersByTimeAsync(ms)
    for (let i = 0; i < 8; i++) {
      await new Promise<void>((r) => setImmediate(r))
      await vi.advanceTimersByTimeAsync(0)
    }
    const ids = (b: AgentJournalMessageItem) =>
      orchestrationMailNotice(b.from)?.messages.map((x) => x.messageId) ?? []
    return [...cards.values()].map(ids)
  }
  const rowOf = (id: string) => mail.db.getMessageById(id)!
  const send = async (p: Record<string, unknown>, c: Record<string, unknown> = {}) =>
    receiptOf(await harness.call('orchestration.send', p, { runtime: mail.runtime, ...c }))
  const sendDocs = (x: Record<string, unknown> = {}, c?: Record<string, unknown>) =>
    send({ from: 'qa-gate', to: 'bot:Docs', type: 'status', subject: 's', body: 'b', ...x }, c)
  const docsMbx = `orca_session_id:${F.DOCS_CHAT}`
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    ;[mail, items] = [F.setupBotMail(harness), BotItemsStore.open(':memory:')]
    vi.spyOn(mail.runtime.botItems, 'store').mockReturnValue(F.memoryBotItemsRemote(items))
  })
  afterEach(() => (items.dispose(), vi.restoreAllMocks(), harness.cleanup(), vi.useRealTimers()))

  it('explicit local --type status to a non-group bot marks passive:true, updates receipt/view, and parks on an idle chat', async () => {
    const r = await sendDocs({ subject: 'Build green', body: 'All checks passed.' })
    const [row, p] = [rowOf(r.id), JSON.parse(rowOf(r.id).payload ?? 'null')]
    const q = !!row.payload?.includes(BOT_QUIET_MARKER)
    expect([isPassive(row), p.passive, q]).toEqual([true, true, false])
    expect(p.botRequest.next).toContain('there is nothing to answer.')
    expect(r.next).toContain('reads this on its next turn')
    expect(r.next).toContain('--type question or --type handoff')
    expect(await idle(F.DOCS_CHAT, 60 * 60_000)).toEqual([])
    const ids = mail.db.getUndeliveredUnreadMessages(docsMbx).map((m) => m.id)
    expect([rowOf(row.id).read, ids]).toEqual([0, [row.id]])
  })

  it('explicit --type status with high priority or threadId stays waking, and plain untyped or forged passive wakes idle chats', async () => {
    const hi = await sendDocs({ priority: 'high', subject: 'Urgent' })
    const th = await sendDocs({ threadId: 't1', subject: 'Threaded' })
    expect([isPassive(rowOf(hi.id)), isPassive(rowOf(th.id))]).toEqual([false, false])
    expect(rowOf(hi.id).payload).toContain(BOT_QUIET_MARKER)
    expect(await idle(F.DOCS_CHAT, 0)).toEqual([[hi.id, th.id]])
    const paired = await sendDocs({ subject: 'Paired' }, { pairedDeviceId: 'device_a' })
    expect([isPassive(rowOf(paired.id)), await idle(F.DOCS_CHAT)]).toEqual([false, [[paired.id]]])
    const to = `orca_session_id:${PLAIN}`
    const plain = await send({ from: 'cli-handoff', to, subject: 'Task', body: 'Go.' })
    const payload = '{"passive":true,"note":"kept"}'
    const forged = await send({ from: 'untrusted', to, subject: 'F', body: 'x', payload })
    const [pRow, fRow] = [rowOf(plain.id), rowOf(forged.id)]
    expect([isPassive(pRow), isPassive(fRow)]).toEqual([false, false])
    const kept = JSON.parse(fRow.payload!)
    expect([kept, await idle(PLAIN)]).toEqual([{ note: 'kept' }, [[pRow.id, fRow.id]]])
  })

  it('regression: --on peer-mail delivery (plain chat AND bot chat) and commentAsMaker wake idle chats', async () => {
    const base = { senderLabel: 'agent on ServerA', body: 'Ready.', subject: 'R' }
    const to = `orca_session_id:${PLAIN}`
    const pm = { ...base, conversationId: 'c1', messageId: 'p1', to, peerFingerprint: 'fp1' }
    await storePeerMailForAgent(mail.runtime, { ...pm, senderSnapshot: undefined }, () => null)
    expect([isPassive(rowOf('p1')), await idle(PLAIN)]).toEqual([false, [['p1']]])
    const type = 'status' as const
    const bm = { ...base, conversationId: 'c2', messageId: 'b1', to: 'bot:Docs', type }
    const res = await deliverPeerMailToBot(mail.runtime, bm, 'fp1', undefined, null)
    const bmCheck = [res, isPassive(rowOf('b1')), await idle(F.DOCS_CHAT)]
    expect(bmCheck).toEqual(['delivered', false, [['b1']]])
    const src = { kind: 'thread' as const, title: null }
    const madeBy = { botId: 'ranger', chatId: F.RANGER_CHAT }
    const spec = { ownerBotId: 'docs', chatId: F.DOCS_CHAT, source: src, title: 'G' }
    const owner = { kind: 'bot' as const, botId: 'docs', chatId: F.DOCS_CHAT }
    const { uid } = items.add({ ...spec, status: 'working', links: [], madeBy }, owner)
    const bot = mail.bots.find((x) => x.id === 'ranger')!
    const actor = { kind: 'bot' as const, ...madeBy }
    const ctx = { bot, actor, sessionId: F.RANGER_CHAT, source: src, actsForAccounts: null }
    const deps = { runtime: mail.runtime, orchestrationCaller: F.caller(F.RANGER_CHAT) }
    await commentAsMaker(deps, ctx, items.get(uid)!, 'Steps.')
    const inbox = mail.db.getUndeliveredUnreadMessages(docsMbx)
    expect([inbox.map(isPassive), await idle(F.DOCS_CHAT)]).toEqual([[false], [[inbox[0]!.id]]])
  })

  it('regression: finished-worker worker_done, escalation, decision_gate, and status to a bot-coordinated Run stay non-passive and wake', async () => {
    const dispatch = F.dispatchWorker(mail.db)
    mail.db.completeDispatch(dispatch.id)
    const runMbx = `run:${dispatch.run_id}`
    const sentIds: string[] = []
    for (const type of ['worker_done', 'escalation', 'decision_gate', 'status'] as const) {
      const r = receiptOf(await mail.send(F.WORKER, { type, subject: `late ${type}`, body: type }))
      expect([rowOf(r.id).to_handle, isPassive(rowOf(r.id))], type).toEqual([runMbx, false])
      expect(r.next, type).not.toContain('reads this on its next turn')
      sentIds.push(r.id)
    }
    expect(await idle(F.RANGER_THREAD, WAIT, runMbx)).toEqual([sentIds])
  })
})
