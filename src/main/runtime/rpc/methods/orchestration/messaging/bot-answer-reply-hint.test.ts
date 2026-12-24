import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { formatMessageBanner } from '../../../../orchestration/mailbox/formatting/message-formatting'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  DOCS_CHAT,
  RANGER_THREAD,
  serveLiveChats,
  setupBotMail
} from './bot-recipient.test-fixture'
import { chatReader, replyFollowUp } from './reply-follow-up'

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

/** The mail with this body, as `reader` sees it. */
function received(reader: string, body: string) {
  const message = mail.db
    .getAllMessagesForHandle(`orca_session_id:${reader}`)
    .find((candidate) => candidate.body === body)!
  const followUp = replyFollowUp(mail.runtime, mail.db, message, chatReader(mail.db, reader))
  return { id: message.id, banner: formatMessageBanner(message, { peerMail: mail.db, followUp }) }
}

it.each(['question', 'handoff'])(
  "prompts no reply to a bot's answers to a %s, and still takes one",
  async (type) => {
    await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type, body: 'Update the guide' })
    const request = received(DOCS_CHAT, 'Update the guide')
    expect(request.banner).toContain(`[Reply: orca orchestration reply --id ${request.id} `)

    for (const answer of ['On it', 'Guide updated']) {
      await mail.reply(DOCS_CHAT, { id: request.id, body: answer })
      const { id, banner } = received(RANGER_THREAD, answer)
      // The id stays: the answer may ask something back.
      expect(banner).toContain(
        `don't acknowledge it; reply to ${id} only if it asks you something]`
      )
      expect(banner).not.toContain('[Reply: ')
    }

    // What the asker chooses to say back may be a question, so it keeps its reply.
    await mail.reply(RANGER_THREAD, {
      id: received(RANGER_THREAD, 'Guide updated').id,
      body: 'Which page?'
    })
    const followUpQuestion = received(DOCS_CHAT, 'Which page?')
    expect(followUpQuestion.banner).toContain(
      `[Reply: orca orchestration reply --id ${followUpQuestion.id} `
    )
  }
)
