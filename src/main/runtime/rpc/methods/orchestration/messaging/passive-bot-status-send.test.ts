// End-to-end producer & regression proof through real orchestration.send, commentAsMaker, and
// peer-mail (--on) delivery into OrchestrationStructuredMailboxPointerDelivery.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { BOT_QUIET_MARKER } from '../../../../../../shared/bot-quiet-result'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import * as C from '../../../../orchestration/mailbox/structured-mail/structured-mail-coalesce'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import type * as BotsChats from '../../bots-chats'
import * as F from './bot-recipient.test-fixture'
import { commentAsMaker } from '../../bots-items-maker-comment'
import { deliverPeerMailToBot } from '../federation/peer-mail-bot-delivery'
import { storePeerMailForAgent } from '../federation/peer-mail-agent-store'

const { isPassive, STRUCTURED_MAIL_COALESCE_MS: WAIT } = C
const PLAIN = testOrcaSessionId('99999999-9999-4999-8999-999999999999')
vi.mock('../../bots-chats', async (orig) => ({
  ...(await orig<typeof BotsChats>()),
  botChatTakingMail: async (_r: unknown, _b: unknown, id: string) => ({
    title: null,
    sessionId: id
  })
}))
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
vi.mock('./recipient-routing', async (orig) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await orig<typeof RecipientRouting>()
  )
)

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
    const obs = async (_: string, op: string) =>
      ({ kind: cards.has(op) ? 'accepted' : 'absent' }) as const
    new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => mail.db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (h) => (h === m ? { sessionId: s, dispatchId: null } : null),
      mailboxEnded: () => false,
      unresolvedCustody: () => 'elsewhere',
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'sender', agent: null }),
      host: {
        send: async (i) => {
          if (!i.stillOwed()) {
            return { kind: 'obsolete' }
          }
          cards.set(i.operationId, i.body)
          i.admitted?.()
          return { kind: 'sent', state: 'accepted' }
        },
        observe: obs,
        wakeQueue: () => undefined,
        withdraw: obs,
        idle: async () => true,
        canJoinTurn: async () => false,
        currentFence: () => 1,
        watchJournal: () => () => {}
      }
    }).deliverForHandle(m)
    await vi.advanceTimersByTimeAsync(ms)
    for (let i = 0; i < 8; i++) {
      await new Promise<void>((r) => setImmediate(r))
      await vi.advanceTimersByTimeAsync(0)
    }
    return [...cards.values()].map(
      (b) => orchestrationMailNotice(b.from)?.messages.map((x) => x.messageId) ?? []
    )
  }
  const rowOf = (id: string) => mail.db.getMessageById(id)!
  const send = async (params: Record<string, unknown>, ctx: Record<string, unknown> = {}) =>
    receiptOf(await harness.call('orchestration.send', params, { runtime: mail.runtime, ...ctx }))
  const sendDocs = (extra: Record<string, unknown> = {}, ctx?: Record<string, unknown>) =>
    send(
      { from: 'qa-gate', to: 'bot:Docs', type: 'status', subject: 's', body: 'b', ...extra },
      ctx
    )
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    mail = F.setupBotMail(harness)
    items = BotItemsStore.open(':memory:')
    vi.spyOn(mail.runtime.botItems, 'store').mockReturnValue(F.memoryBotItemsRemote(items))
  })
  afterEach(() => {
    items.dispose()
    vi.restoreAllMocks()
    harness.cleanup()
    vi.useRealTimers()
  })

  it('explicit local --type status to a non-group bot marks passive:true, updates receipt/view, and parks on an idle chat', async () => {
    const r = await sendDocs({ subject: 'Build green', body: 'All checks passed.' })
    const row = rowOf(r.id)
    const p = JSON.parse(row.payload ?? 'null')
    expect([isPassive(row), p.passive, row.payload?.includes(BOT_QUIET_MARKER)]).toEqual([
      true,
      true,
      false
    ])
    expect(p.botRequest.next).toContain('there is nothing to answer.')
    expect(r.next).toContain('reads this on its next turn')
    expect(r.next).toContain('--type question or --type handoff')
    expect(await idle(F.DOCS_CHAT, 60 * 60_000)).toEqual([])
    const unread = mail.db.getUndeliveredUnreadMessages(`orca_session_id:${F.DOCS_CHAT}`)
    expect([rowOf(row.id).read, unread.map((m) => m.id)]).toEqual([0, [row.id]])
  })

  it('explicit --type status with high priority or threadId stays waking, and plain untyped or forged passive wakes idle chats', async () => {
    const [hi, th] = [
      await sendDocs({ priority: 'high', subject: 'Urgent' }),
      await sendDocs({ threadId: 't1', subject: 'Threaded' })
    ]
    expect([isPassive(rowOf(hi.id)), isPassive(rowOf(th.id))]).toEqual([false, false])
    expect(rowOf(hi.id).payload).toContain(BOT_QUIET_MARKER)
    expect(await idle(F.DOCS_CHAT, 0)).toEqual([[hi.id, th.id]])
    const paired = await sendDocs({ subject: 'Paired' }, { pairedDeviceId: 'device_a' })
    expect([isPassive(rowOf(paired.id)), await idle(F.DOCS_CHAT)]).toEqual([false, [[paired.id]]])
    const to = `orca_session_id:${PLAIN}`
    const plain = await send({ from: 'cli-handoff', to, subject: 'Task', body: 'Go.' })
    const fp = '{"passive":true,"note":"kept"}'
    const forged = await send({ from: 'untrusted', to, subject: 'F', body: 'x', payload: fp })
    const [pRow, fRow] = [rowOf(plain.id), rowOf(forged.id)]
    expect([isPassive(pRow), isPassive(fRow), JSON.parse(fRow.payload!)]).toEqual([
      false,
      false,
      { note: 'kept' }
    ])
    expect(await idle(PLAIN)).toEqual([[pRow.id, fRow.id]])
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
    expect([res, isPassive(rowOf('b1')), await idle(F.DOCS_CHAT)]).toEqual([
      'delivered',
      false,
      [['b1']]
    ])
    const src = { kind: 'thread' as const, title: null }
    const madeBy = { botId: 'ranger', chatId: F.RANGER_CHAT }
    const spec = { ownerBotId: 'docs', chatId: F.DOCS_CHAT, source: src, title: 'G' }
    const { uid } = items.add(
      { ...spec, status: 'working', links: [], madeBy },
      { kind: 'bot', botId: 'docs', chatId: F.DOCS_CHAT }
    )
    const bot = mail.bots.find((x) => x.id === 'ranger')!
    const actor = { kind: 'bot' as const, ...madeBy }
    const ctx = { bot, actor, sessionId: F.RANGER_CHAT, source: src, actsForAccounts: null }
    const deps = { runtime: mail.runtime, orchestrationCaller: F.caller(F.RANGER_CHAT) }
    await commentAsMaker(deps, ctx, items.get(uid)!, 'Steps.')
    const inbox = mail.db.getUndeliveredUnreadMessages(`orca_session_id:${F.DOCS_CHAT}`)
    expect([inbox.map(isPassive), await idle(F.DOCS_CHAT)]).toEqual([[false], [[inbox[0]!.id]]])
  })

  it('regression: finished-worker worker_done, escalation, decision_gate, and status to a bot-coordinated Run stay non-passive and wake', async () => {
    const dispatch = F.dispatchWorker(mail.db)
    mail.db.completeDispatch(dispatch.id)
    const runMbx = `run:${dispatch.run_id}`
    const sentIds: string[] = []
    for (const type of ['worker_done', 'escalation', 'decision_gate', 'status'] as const) {
      const r = receiptOf(await mail.send(F.WORKER, { type, subject: `late ${type}`, body: type }))
      const row = rowOf(r.id)
      expect([row.to_handle, isPassive(row)], type).toEqual([runMbx, false])
      expect(r.next, type).not.toContain('reads this on its next turn')
      sentIds.push(row.id)
    }
    expect(await idle(F.RANGER_THREAD, WAIT, runMbx)).toEqual([sentIds])
  })
})
