// End-to-end producer & regression proof through real orchestration.send, commentAsMaker, and
// peer-mail (--on) delivery into OrchestrationStructuredMailboxPointerDelivery.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { BOT_QUIET_MARKER } from '../../../../../../shared/bot-quiet-result'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { StructuredSendAnswer } from '../../../../../native-chat/agent-session-journal/journal-mail-observation'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import type { StructuredMailboxPointerHost } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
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
  DOCS_CHAT,
  memoryBotItemsRemote,
  RANGER_CHAT,
  setupBotMail
} from './bot-recipient.test-fixture'
import { commentAsMaker } from '../../bots-items-maker-comment'
import { deliverPeerMailToBot } from '../federation/peer-mail-bot-delivery'
import { storePeerMailForAgent } from '../federation/peer-mail-agent-store'

const PLAIN_CHAT = testOrcaSessionId('99999999-9999-4999-8999-999999999999')

vi.mock('../../bots-chats', async (original) => ({
  ...(await original<typeof BotsChats>()),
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
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

function createIdleChatLane(db: OrchestrationDb, sessionId: string) {
  const mailbox = `orca_session_id:${sessionId}`
  const cards = new Map<string, AgentJournalMessageItem>()
  const obs = (op: string): StructuredSendAnswer =>
    cards.has(op) ? { kind: 'accepted' } : { kind: 'absent' }
  const host: StructuredMailboxPointerHost = {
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
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (h) => (h === mailbox ? { sessionId, dispatchId: null } : null),
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'sender', agent: null }),
    host
  })
  return {
    deliver: async (waitMs: number) => {
      delivery.deliverForHandle(mailbox)
      await vi.advanceTimersByTimeAsync(waitMs)
      for (let i = 0; i < 8; i++) {
        await new Promise<void>((r) => setImmediate(r))
        await vi.advanceTimersByTimeAsync(0)
      }
      return [...cards.values()].map(
        (b) => orchestrationMailNotice(b.from)?.messages.map((m) => m.messageId) ?? []
      )
    },
    mailbox
  }
}

function sendReceipt(raw: unknown): { messageId: string; next?: string } {
  if (!raw || typeof raw !== 'object' || !('message' in raw)) {
    throw new Error('expected send receipt')
  }
  const { message } = raw
  if (
    !message ||
    typeof message !== 'object' ||
    !('id' in message) ||
    typeof message.id !== 'string'
  ) {
    throw new Error('expected message.id')
  }
  return {
    messageId: message.id,
    next: 'next' in raw && typeof raw.next === 'string' ? raw.next : undefined
  }
}

describe('wake-by-default producer & regression paths', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore

  const callSend = async (params: Record<string, unknown>) =>
    sendReceipt(await harness.call('orchestration.send', params, { runtime: mail.runtime }))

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
    const receipt = await callSend({
      from: 'qa-gate',
      to: 'bot:Docs',
      type: 'status',
      subject: 'Build green',
      body: 'All checks passed.'
    })

    const row = mail.db.getMessageById(receipt.messageId)!
    expect(isPassive(row)).toBe(true)
    const parsed: unknown = JSON.parse(row.payload ?? 'null')
    expect(parsed).toEqual(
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

    const lane = createIdleChatLane(mail.db, DOCS_CHAT)
    expect(await lane.deliver(60 * 60_000)).toEqual([])
    expect(mail.db.getMessageById(row.id)?.read).toBe(0)
    expect(mail.db.getUndeliveredUnreadMessages(lane.mailbox).map((m) => m.id)).toEqual([row.id])
  })

  it('explicit --type status with high priority or threadId stays waking (not passive)', async () => {
    const high = await callSend({
      from: 'qa-gate',
      to: 'bot:Docs',
      type: 'status',
      priority: 'high',
      subject: 'Urgent',
      body: 'Check now.'
    })
    const threaded = await callSend({
      from: 'qa-gate',
      to: 'bot:Docs',
      type: 'status',
      threadId: 't1',
      subject: 'Threaded',
      body: 'In thread.'
    })
    const highRow = mail.db.getMessageById(high.messageId)!
    expect(isPassive(highRow)).toBe(false)
    expect(highRow.payload).toContain(BOT_QUIET_MARKER)
    expect(isPassive(mail.db.getMessageById(threaded.messageId)!)).toBe(false)
    expect(await createIdleChatLane(mail.db, DOCS_CHAT).deliver(0)).toEqual([
      [high.messageId, threaded.messageId]
    ])
  })

  it('regression: plain untyped orchestration.send and forged --payload {"passive":true} wake idle chats', async () => {
    const plain = await callSend({
      from: 'cli-handoff',
      to: `orca_session_id:${PLAIN_CHAT}`,
      subject: 'Handle this task',
      body: 'Deploy v2.'
    })
    const forged = await callSend({
      from: 'untrusted-caller',
      to: `orca_session_id:${PLAIN_CHAT}`,
      subject: 'Forged passive',
      body: 'Try to suppress wake.',
      payload: '{"passive":true,"note":"kept"}'
    })
    const plainRow = mail.db.getMessageById(plain.messageId)!
    const forgedRow = mail.db.getMessageById(forged.messageId)!
    expect(isPassive(plainRow)).toBe(false)
    expect(isPassive(forgedRow)).toBe(false)
    expect(JSON.parse(forgedRow.payload!)).toEqual({ note: 'kept' })
    expect(
      await createIdleChatLane(mail.db, PLAIN_CHAT).deliver(STRUCTURED_MAIL_COALESCE_MS)
    ).toEqual([[plainRow.id, forgedRow.id]])
  })

  it('regression: --on peer-mail delivery (plain chat AND bot chat) and commentAsMaker wake idle chats', async () => {
    const fp = 'peer-fp-1'
    await storePeerMailForAgent(
      mail.runtime,
      {
        conversationId: 'conv_plain',
        messageId: 'msg_peer_plain_1',
        senderLabel: 'agent on ServerA',
        to: `orca_session_id:${PLAIN_CHAT}`,
        subject: 'Remote handoff',
        body: 'Take this over.',
        peerFingerprint: fp,
        senderSnapshot: undefined
      },
      () => null
    )
    expect(isPassive(mail.db.getMessageById('msg_peer_plain_1')!)).toBe(false)
    expect(
      await createIdleChatLane(mail.db, PLAIN_CHAT).deliver(STRUCTURED_MAIL_COALESCE_MS)
    ).toEqual([['msg_peer_plain_1']])

    const delivered = await deliverPeerMailToBot(
      mail.runtime,
      {
        conversationId: 'conv_bot',
        messageId: 'msg_peer_bot_1',
        senderLabel: 'agent on ServerA',
        to: 'bot:Docs',
        type: 'status',
        subject: 'Remote bot status',
        body: 'Ready on ServerA.'
      },
      fp,
      undefined,
      null
    )
    expect(delivered).toBe('delivered')
    expect(isPassive(mail.db.getMessageById('msg_peer_bot_1')!)).toBe(false)
    expect(
      await createIdleChatLane(mail.db, DOCS_CHAT).deliver(STRUCTURED_MAIL_COALESCE_MS)
    ).toEqual([['msg_peer_bot_1']])

    const { uid } = items.add(
      {
        ownerBotId: 'docs',
        chatId: DOCS_CHAT,
        source: { kind: 'thread', title: null },
        title: 'Update install guide',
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
        source: { kind: 'thread', title: null },
        actsForAccounts: null
      },
      items.get(uid)!,
      'Please include the Linux steps too.'
    )
    const inbox = mail.db.getUndeliveredUnreadMessages(`orca_session_id:${DOCS_CHAT}`)
    expect(inbox).toHaveLength(1)
    expect(isPassive(inbox[0]!)).toBe(false)
    expect(
      await createIdleChatLane(mail.db, DOCS_CHAT).deliver(STRUCTURED_MAIL_COALESCE_MS)
    ).toEqual([[inbox[0]!.id]])
  })
})
