// End-to-end producer & regression proof through real orchestration.send, commentAsMaker, and
// peer-mail (--on) delivery into OrchestrationStructuredMailboxPointerDelivery.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { BOT_QUIET_MARKER } from '../../../../../../shared/bot-quiet-result'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import {
  isPassive,
  STRUCTURED_MAIL_COALESCE_MS
} from '../../../../orchestration/mailbox/structured-mail/structured-mail-coalesce'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import type * as BotsChats from '../../bots-chats'
import {
  caller,
  dispatchWorker,
  DOCS_CHAT,
  memoryBotItemsRemote,
  RANGER_CHAT,
  RANGER_THREAD,
  setupBotMail,
  WORKER
} from './bot-recipient.test-fixture'
import { commentAsMaker } from '../../bots-items-maker-comment'
import { deliverPeerMailToBot } from '../federation/peer-mail-bot-delivery'
import { storePeerMailForAgent } from '../federation/peer-mail-agent-store'

const PLAIN_CHAT = testOrcaSessionId('99999999-9999-4999-8999-999999999999')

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

async function deliverToIdleChat(
  db: OrchestrationDb,
  sessionId: string,
  waitMs: number,
  mailbox = `orca_session_id:${sessionId}`
): Promise<string[][]> {
  const cards = new Map<string, AgentJournalMessageItem>()
  const obs = (op: string) =>
    cards.has(op) ? ({ kind: 'accepted' } as const) : ({ kind: 'absent' } as const)
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (h) => (h === mailbox ? { sessionId, dispatchId: null } : null),
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'sender', agent: null }),
    host: {
      send: async (input) => {
        if (!input.stillOwed()) {
          return { kind: 'obsolete' }
        }
        cards.set(input.operationId, input.body)
        input.admitted?.()
        return { kind: 'sent', state: 'accepted' }
      },
      observe: async (_s, op) => obs(op),
      observeMail: async (a) => ({
        epoch: 'e1',
        state: obs(a.operation_id),
        body: cards.get(a.operation_id) ?? null,
        withdrawal: 'unknown'
      }),
      wakeQueue: () => undefined,
      withdraw: async (_s, op) => obs(op),
      idle: async () => true,
      canJoinTurn: async () => false,
      currentFence: () => 1,
      watchJournal: () => () => {}
    }
  })
  delivery.deliverForHandle(mailbox)
  await vi.advanceTimersByTimeAsync(waitMs)
  for (let i = 0; i < 8; i++) {
    await new Promise<void>((r) => setImmediate(r))
    await vi.advanceTimersByTimeAsync(0)
  }
  return [...cards.values()].map(
    (b) => orchestrationMailNotice(b.from)?.messages.map((m) => m.messageId) ?? []
  )
}

function sendReceipt(raw: unknown): { messageId: string; next?: string } {
  const obj = raw && typeof raw === 'object' ? raw : null
  const msg =
    obj && 'message' in obj && obj.message && typeof obj.message === 'object' ? obj.message : null
  if (!msg || !('id' in msg) || typeof msg.id !== 'string') {
    throw new Error('expected send receipt')
  }
  return {
    messageId: msg.id,
    next: 'next' in obj! && typeof obj.next === 'string' ? obj.next : undefined
  }
}

describe('wake-by-default producer & regression paths', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore
  const callSend = async (params: Record<string, unknown>) =>
    sendReceipt(await harness.call('orchestration.send', params, { runtime: mail.runtime }))
  const sendDocsStatus = (extra: Record<string, unknown> = {}) =>
    callSend({ from: 'qa-gate', to: 'bot:Docs', type: 'status', subject: 's', body: 'b', ...extra })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    mail = setupBotMail(harness)
    items = BotItemsStore.open(':memory:')
    vi.spyOn(mail.runtime.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
  })
  afterEach(() => {
    items.dispose()
    vi.restoreAllMocks()
    harness.cleanup()
    vi.useRealTimers()
  })

  it('explicit local --type status to a non-group bot marks passive:true, updates receipt/view, and parks on an idle chat', async () => {
    const receipt = await sendDocsStatus({ subject: 'Build green', body: 'All checks passed.' })
    const row = mail.db.getMessageById(receipt.messageId)!
    expect(isPassive(row)).toBe(true)
    expect(JSON.parse(row.payload ?? 'null')).toEqual(
      expect.objectContaining({
        passive: true,
        botRequest: expect.objectContaining({
          next: 'Use it in your own work if it bears on it; there is nothing to answer.'
        })
      })
    )
    expect(row.payload).not.toContain(BOT_QUIET_MARKER)
    expect(receipt.next).toContain('reads this on its next turn')
    expect(receipt.next).toContain('--type question or --type handoff')
    expect(await deliverToIdleChat(mail.db, DOCS_CHAT, 60 * 60_000)).toEqual([])
    expect(mail.db.getMessageById(row.id)?.read).toBe(0)
    expect(
      mail.db.getUndeliveredUnreadMessages(`orca_session_id:${DOCS_CHAT}`).map((m) => m.id)
    ).toEqual([row.id])
  })

  it('explicit --type status with high priority or threadId stays waking, and plain untyped or forged passive wakes idle chats', async () => {
    const high = await sendDocsStatus({ priority: 'high', subject: 'Urgent' })
    const threaded = await sendDocsStatus({ threadId: 't1', subject: 'Threaded' })
    const highRow = mail.db.getMessageById(high.messageId)!
    expect(isPassive(highRow)).toBe(false)
    expect(highRow.payload).toContain(BOT_QUIET_MARKER)
    expect(isPassive(mail.db.getMessageById(threaded.messageId)!)).toBe(false)
    expect(await deliverToIdleChat(mail.db, DOCS_CHAT, 0)).toEqual([
      [high.messageId, threaded.messageId]
    ])

    const plain = await callSend({
      from: 'cli-handoff',
      to: `orca_session_id:${PLAIN_CHAT}`,
      subject: 'Task',
      body: 'Deploy.'
    })
    const forged = await callSend({
      from: 'untrusted',
      to: `orca_session_id:${PLAIN_CHAT}`,
      subject: 'Forged',
      body: 'x',
      payload: '{"passive":true,"note":"kept"}'
    })
    const plainRow = mail.db.getMessageById(plain.messageId)!
    const forgedRow = mail.db.getMessageById(forged.messageId)!
    expect(isPassive(plainRow)).toBe(false)
    expect(isPassive(forgedRow)).toBe(false)
    expect(JSON.parse(forgedRow.payload!)).toEqual({ note: 'kept' })
    expect(await deliverToIdleChat(mail.db, PLAIN_CHAT, STRUCTURED_MAIL_COALESCE_MS)).toEqual([
      [plainRow.id, forgedRow.id]
    ])
  })

  it('regression: --on peer-mail delivery (plain chat AND bot chat) and commentAsMaker wake idle chats', async () => {
    const fp = 'peer-fp-1'
    await storePeerMailForAgent(
      mail.runtime,
      {
        conversationId: 'c1',
        messageId: 'msg_peer_plain_1',
        senderLabel: 'agent on ServerA',
        to: `orca_session_id:${PLAIN_CHAT}`,
        subject: 'Remote',
        body: 'Take over.',
        peerFingerprint: fp,
        senderSnapshot: undefined
      },
      () => null
    )
    expect(isPassive(mail.db.getMessageById('msg_peer_plain_1')!)).toBe(false)
    expect(await deliverToIdleChat(mail.db, PLAIN_CHAT, STRUCTURED_MAIL_COALESCE_MS)).toEqual([
      ['msg_peer_plain_1']
    ])

    const delivered = await deliverPeerMailToBot(
      mail.runtime,
      {
        conversationId: 'c2',
        messageId: 'msg_peer_bot_1',
        senderLabel: 'agent on ServerA',
        to: 'bot:Docs',
        type: 'status',
        subject: 'Remote status',
        body: 'Ready.'
      },
      fp,
      undefined,
      null
    )
    expect(delivered).toBe('delivered')
    expect(isPassive(mail.db.getMessageById('msg_peer_bot_1')!)).toBe(false)
    expect(await deliverToIdleChat(mail.db, DOCS_CHAT, STRUCTURED_MAIL_COALESCE_MS)).toEqual([
      ['msg_peer_bot_1']
    ])

    const src = { kind: 'thread' as const, title: null }
    const { uid } = items.add(
      {
        ownerBotId: 'docs',
        chatId: DOCS_CHAT,
        source: src,
        title: 'Guide',
        status: 'working',
        links: [],
        madeBy: { botId: 'ranger', chatId: RANGER_CHAT }
      },
      { kind: 'bot', botId: 'docs', chatId: DOCS_CHAT }
    )
    const ranger = mail.bots.find((bot) => bot.id === 'ranger')!
    await commentAsMaker(
      { runtime: mail.runtime, orchestrationCaller: caller(RANGER_CHAT) },
      {
        bot: ranger,
        actor: { kind: 'bot', botId: 'ranger', chatId: RANGER_CHAT },
        sessionId: RANGER_CHAT,
        source: src,
        actsForAccounts: null
      },
      items.get(uid)!,
      'Include Linux steps.'
    )
    const inbox = mail.db.getUndeliveredUnreadMessages(`orca_session_id:${DOCS_CHAT}`)
    expect(inbox).toHaveLength(1)
    expect(isPassive(inbox[0]!)).toBe(false)
    expect(await deliverToIdleChat(mail.db, DOCS_CHAT, STRUCTURED_MAIL_COALESCE_MS)).toEqual([
      [inbox[0]!.id]
    ])
  })

  it('regression: finished-worker worker_done, escalation, decision_gate, and status to a bot-coordinated Run stay non-passive and wake', async () => {
    const dispatch = dispatchWorker(mail.db)
    mail.db.completeDispatch(dispatch.id)
    const runMailbox = `run:${dispatch.run_id}`
    const sentIds: string[] = []
    for (const type of ['worker_done', 'escalation', 'decision_gate', 'status'] as const) {
      const receipt = sendReceipt(
        await mail.send(WORKER, { type, subject: `late ${type}`, body: `Follow-up (${type}).` })
      )
      const row = mail.db.getMessageById(receipt.messageId)!
      expect(row.to_handle, type).toBe(runMailbox)
      expect(isPassive(row), type).toBe(false)
      expect(receipt.next, type).not.toContain('reads this on its next turn')
      sentIds.push(row.id)
    }
    expect(
      await deliverToIdleChat(mail.db, RANGER_THREAD, STRUCTURED_MAIL_COALESCE_MS, runMailbox)
    ).toEqual([sentIds])
  })
})
