import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import type * as SessionLineage from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { DOCS_CHAT, RANGER_THREAD, setupBotMail } from './bot-recipient.test-fixture'
import { tellSenderNotStarted } from './bot-request-sender-notice'

// The pending notice's advice must start the failed chat's turn when the sender follows it.

const lineage = vi.hoisted(() => ({ installed: false }))
vi.mock(
  '../../../../orchestration/addressing/session-lineage/structured-session-lineage',
  async (original) => {
    const actual = await original<typeof SessionLineage>()
    return {
      ...actual,
      // Session records installed, as on a running host; routing itself is the fixture's.
      readAgentSessionRecordStore: () =>
        lineage.installed ? ({} as never) : actual.readAgentSessionRecordStore()
    }
  }
)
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

const harness = createOrchestrationRpcHarness()
let mail: ReturnType<typeof setupBotMail>

beforeEach(() => {
  mail = setupBotMail(harness)
})
afterEach(() => {
  lineage.installed = false
  vi.restoreAllMocks()
  harness.cleanup()
})

it("a reply to the not-started notice lands in the request's chat and wakes it", async () => {
  const docsChat = `orca_session_id:${DOCS_CHAT}`
  const asked = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'question', body: 'b' })
  const request = mail.db.getMessageById(asked.message.id)!
  expect(request.to_handle).toBe(docsChat)
  mail.db.reserveStructuredMailSend({
    mailbox_handle: docsChat,
    message_id: request.id,
    session_id: DOCS_CHAT,
    operation_id: 'op-1',
    minted_at_ms: 1
  })

  lineage.installed = true
  expect(
    tellSenderNotStarted(
      mail.runtime,
      mail.db,
      request,
      { sessionId: DOCS_CHAT, operationId: 'op-1' },
      { card: false }
    )
  ).toBe('told')
  lineage.installed = false
  const notice = mail.db
    .getAllMessagesForHandle(`orca_session_id:${RANGER_THREAD}`)
    .find((m) => m.from_handle === docsChat)
  expect(notice?.body).toContain('reply to this message')

  vi.mocked(mail.runtime.notifyMessageArrived).mockClear()
  await mail.reply(RANGER_THREAD, { id: notice!.id, body: 'still need this' })

  const prompt = mail.db.getAllMessagesForHandle(docsChat).find((m) => m.body === 'still need this')
  expect(prompt?.from_handle).toBe(`orca_session_id:${RANGER_THREAD}`)
  expect(mail.runtime.notifyMessageArrived).toHaveBeenCalledWith(docsChat, prompt!.type)
  // The request stays open and unread, so that turn hands it over.
  expect(mail.db.getMessageById(request.id)?.read).toBe(0)
  expect(mail.db.getBotRequestOutcome(request.id)).toBeNull()
})
