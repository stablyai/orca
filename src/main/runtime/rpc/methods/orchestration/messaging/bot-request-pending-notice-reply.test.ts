import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  DOCS_CHAT,
  RANGER_THREAD,
  WORKER,
  dispatchWorker,
  serveLiveChats,
  setupBotMail
} from './bot-recipient.test-fixture'
import { tellSenderNotStarted } from './bot-request-sender-notice'
import { replyFollowUp, chatReader } from './reply-follow-up'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

// The pending notice's advice must start the failed chat's turn when its sender follows it, from
// whichever mailbox Orca's own routing delivered the notice to.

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

const docsChat = `orca_session_id:${DOCS_CHAT}`
const harness = createOrchestrationRpcHarness()
let mail: ReturnType<typeof setupBotMail>

beforeEach(() => {
  mail = setupBotMail(harness)
  serveLiveChats()
})
afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  harness.cleanup()
})

/** `sender` asks Docs, Docs's chat never starts for it, and the notice goes where Orca routes it. */
async function notStartedNotice(sender: string) {
  const asked = await mail.sent(sender, { to: 'bot:Docs', type: 'question', body: 'b' })
  const request = mail.db.getMessageById(asked.message.id)!
  expect(request.to_handle).toBe(docsChat)
  mail.db.reserveStructuredMailSend({
    mailbox_handle: docsChat,
    message_id: request.id,
    session_id: DOCS_CHAT,
    operation_id: 'op-1',
    minted_at_ms: 1
  })
  expect(
    tellSenderNotStarted(
      mail.runtime,
      mail.db,
      request,
      { sessionId: DOCS_CHAT, operationId: 'op-1' },
      { card: false }
    )
  ).toBe('told')
  const row = mail.db.db
    .prepare('SELECT id FROM messages WHERE from_handle = ? AND id != ?')
    .get(docsChat, request.id)
  const notice = mail.db.getMessageById(row && 'id' in row ? String(row.id) : '')!
  expect(notice.body).toContain('reply to this message')
  return { request, notice }
}

/** The sender follows the notice: its banner offers a reply, and the reply wakes Docs's chat. */
async function replyPromptsDocs(
  sender: string,
  request: { id: string },
  notice: { id: string; to_handle: string }
) {
  const noticeId = notice.id
  const reader = chatReader(mail.db, sender)
  expect(replyFollowUp(mail.runtime, mail.db, mail.db.getMessageById(noticeId)!, reader)).toBe(
    undefined
  )
  vi.mocked(mail.runtime.notifyMessageArrived).mockClear()
  await mail.reply(sender, { id: noticeId, body: 'still need this' })

  const prompt = mail.db.getAllMessagesForHandle(docsChat).find((m) => m.body === 'still need this')
  // Sent from the mailbox the notice reached, as any reply is.
  expect(prompt?.from_handle).toBe(notice.to_handle)
  expect(mail.runtime.notifyMessageArrived).toHaveBeenCalledWith(docsChat, prompt!.type)
  // The request stays open and unread, so that turn hands it over.
  expect(mail.db.getMessageById(request.id)?.read).toBe(0)
  expect(mail.db.getBotRequestOutcome(request.id)).toBeNull()
}

it('a chat replies to the notice in its own mailbox', async () => {
  const { request, notice } = await notStartedNotice(RANGER_THREAD)
  expect(notice.to_handle).toBe(`orca_session_id:${RANGER_THREAD}`)
  await replyPromptsDocs(RANGER_THREAD, request, notice)
})

it('a chat coordinating a Run replies to the notice in its Run mailbox', async () => {
  const run = mail.db.createRun({
    objective: 'Ranger run',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId(RANGER_THREAD)
  })
  const { request, notice } = await notStartedNotice(RANGER_THREAD)
  expect(notice.to_handle).toBe(`run:${run.id}`)
  await replyPromptsDocs(RANGER_THREAD, request, notice)
})

it('a worker replies to the notice in its Dispatch mailbox', async () => {
  const dispatch = dispatchWorker(mail.db)
  const { request, notice } = await notStartedNotice(WORKER)
  expect(notice.to_handle).toBe(`dispatch:${dispatch.id}`)
  await replyPromptsDocs(WORKER, request, notice)
})
