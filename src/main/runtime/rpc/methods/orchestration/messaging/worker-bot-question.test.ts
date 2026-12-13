import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { isDeliberateRest } from '../../../../orchestration/workers/turn-stops/worker-turn-stop-report'
import {
  DOCS_CHAT,
  WORKER,
  dispatchWorker,
  serveLiveChats,
  setupBotMail
} from './bot-recipient.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

// A worker's question to a bot holds its turn stop until the bot answers, without tying the worker's
// separate bot questions together the way its mail with its coordinator is.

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

function askDocs(body: string, threadId?: string) {
  return mail.sent(WORKER, { to: 'bot:Docs', type: 'question', body, threadId })
}

it('warns about a newer bot question only when it follows up on the same thread', async () => {
  dispatchWorker(mail.db)
  const branch = await askDocs('Which branch?')
  const port = await askDocs('Which port?')
  const superseded = expect.arrayContaining([expect.objectContaining({ code: 'superseded_reply' })])

  const first = await mail.reply(DOCS_CHAT, { id: branch.message.id, body: 'main' })
  expect(mail.db.getBotRequestOutcome(branch.message.id)).toBe('answered')
  expect(first).not.toHaveProperty('warnings', superseded)

  await askDocs('Is port 3000 still available?', port.message.id)
  const second = await mail.reply(DOCS_CHAT, { id: port.message.id, body: '3000' })
  expect(second).toHaveProperty('warnings', superseded)
})

it('holds a clean stop only while the worker’s bot question is open and no newer mail has arrived', async () => {
  const dispatch = dispatchWorker(mail.db)
  const resting = (reason: 'finished' | 'errored') =>
    isDeliberateRest(
      mail.db,
      { kind: 'local', dispatch },
      { reason },
      { isWaitingForMail: () => false }
    )
  const first = await askDocs('Which draft?')
  expect(resting('finished')).toBe(true)
  expect(resting('errored')).toBe(false)
  mail.db.recordBotAnswer(first.message.id)
  expect(resting('finished')).toBe(false)

  await askDocs('Which section?')
  expect(resting('finished')).toBe(true)
  mail.db.insertMessage({
    from: `orca_session_id:${DOCS_CHAT}`,
    to: `dispatch:${dispatch.id}`,
    type: 'status',
    subject: 'Please keep going'
  })
  expect(resting('finished')).toBe(false)
})
