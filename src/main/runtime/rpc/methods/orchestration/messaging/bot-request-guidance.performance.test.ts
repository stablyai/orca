import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { caller, DOCS_CHAT, RANGER_THREAD, setupBotMail } from './bot-recipient.test-fixture'
import { readBotChatMailHold } from '../../../../../bots/bot-chat-mail-hold'
import { sendItemRequest } from '../../bots-items-add'
import { deliverPeerMailToBot } from '../federation/peer-mail-bot-delivery'
import type * as RecipientRouting from './recipient-routing'

vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock('../../../../../bots/bot-chat-mail-hold', () => ({ readBotChatMailHold: vi.fn() }))
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

const harness = createOrchestrationRpcHarness()
afterEach(() => harness.cleanup())

// #54973: delivery paths that discard the guidance must skip its hold read.
it('reads the hold only for a sender that receives the guidance', async () => {
  const mail = setupBotMail(harness)
  const to = `orca_session_id:${DOCS_CHAT}`
  const readHold = vi.mocked(readBotChatMailHold)
  readHold.mockResolvedValue({ usageLimit: { state: 'none' } })

  const direct = await mail.sent(RANGER_THREAD, {
    to: 'bot:Docs',
    type: 'question',
    subject: 'Direct request'
  })
  expect(direct.next).toContain('no reset time to promise')
  expect(mail.db.getMessageById(direct.message.id)?.to_handle).toBe(to)
  expect(readHold).toHaveBeenCalledExactlyOnceWith(mail.runtime, DOCS_CHAT)
  readHold.mockClear()
  vi.mocked(mail.runtime.notifyMessageArrived).mockClear()

  const item = await sendItemRequest(
    { runtime: mail.runtime, orchestrationCaller: caller(RANGER_THREAD) },
    {
      to: 'bot:Docs',
      type: 'handoff',
      messageId: 'item-mail',
      subject: 'Item request',
      body: 'Please handle it'
    }
  )
  expect(item.landed).toBe(DOCS_CHAT)
  expect(mail.db.getMessageById('item-mail')?.to_handle).toBe(to)
  expect(mail.runtime.notifyMessageArrived).not.toHaveBeenCalled()
  item.nudge()
  expect(mail.runtime.notifyMessageArrived).toHaveBeenCalledExactlyOnceWith(to, 'handoff')

  const paired = {
    to: 'bot:Docs',
    type: 'question' as const,
    conversationId: 'peer-conversation',
    messageId: 'peer-mail',
    senderLabel: 'Paired computer',
    subject: 'Paired request'
  }
  expect(await deliverPeerMailToBot(mail.runtime, paired, 'fingerprint', undefined)).toBe(
    'delivered'
  )
  expect(await deliverPeerMailToBot(mail.runtime, paired, 'fingerprint', undefined)).toBe(
    'delivered'
  )
  expect(mail.db.getMessageById(paired.messageId)?.to_handle).toBe(to)
  expect(readHold).not.toHaveBeenCalled()
})
