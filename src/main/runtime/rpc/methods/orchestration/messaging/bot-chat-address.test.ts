import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import {
  botSessionTabsMock,
  DOCS_CHAT,
  memoryBotItemsRemote,
  RANGER_CHAT,
  RANGER_THREAD,
  serveLiveChats,
  setupBotMail,
  withChat
} from './bot-recipient.test-fixture'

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

describe('orchestration.send --item to a terminal handle or session id', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('refuses with the worker-start --terminal --item pointer and sends or starts nothing', async () => {
    const sessionRef = 'orca_session_id:550e8400-e29b-41d4-a716-446655440000'

    await expect(
      mail.send(RANGER_THREAD, { to: 'term_9f3c', item: '2', type: 'dispatch', body: 'Fix login' })
    ).rejects.toThrow(/orca orchestration worker-start --terminal term_9f3c --item 2 --spec/)
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'terminal:term_9f3c',
        item: '2',
        type: 'dispatch',
        body: 'Fix login'
      })
    ).rejects.toThrow(/orca orchestration worker-start --terminal term_9f3c --item 2 --spec/)
    await expect(
      mail.send(RANGER_THREAD, { to: sessionRef, item: '2', type: 'dispatch', body: 'Fix login' })
    ).rejects.toThrow(
      new RegExp(`orca orchestration worker-start --terminal ${sessionRef} --item 2 --spec`)
    )

    expect(mail.db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 0 })
    expect(mail.db.db.prepare('SELECT COUNT(*) AS n FROM dispatch_contexts').get()).toEqual({
      n: 0
    })
  })
})

const RANGER_THREAD_CLEARED = '66666666-6666-4666-8666-666666666666'

describe('orchestration.send --item with --chat', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore

  beforeEach(() => {
    mail = setupBotMail(harness)
    withChat.mockImplementation((_botId, _of, work) => work(RANGER_CHAT))
    serveLiveChats()
    items = BotItemsStore.open(':memory:')
    vi.spyOn(mail.runtime.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
    vi.spyOn(mail.runtime.botItems, 'chatRootOf').mockImplementation((id) =>
      id === RANGER_THREAD_CLEARED ? RANGER_THREAD : id
    )
    items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'thread', title: null },
        title: 'Fix the install docs',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD }
    )
  })
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    items.dispose()
    vi.restoreAllMocks()
    harness.cleanup()
  })

  const send = (params: Record<string, unknown>) =>
    mail.send(DOCS_CHAT, {
      to: 'bot:Ranger',
      type: 'question',
      body: 'Done?',
      item: '1',
      ...params
    })
  const recipients = () => mail.db.db.prepare('SELECT to_handle FROM messages').all()

  it.each([
    ['the bare id', RANGER_THREAD],
    ['the id it has since a /clear', RANGER_THREAD_CLEARED],
    ['the id `orca bot chats` prints', `chat:${RANGER_THREAD}`],
    ['its session address', `orca_session_id:${RANGER_THREAD}`]
  ])("lands in the item's chat with %s", async (_, chat) => {
    await send({ chat })
    expect(recipients()).toEqual([{ to_handle: `orca_session_id:${RANGER_THREAD}` }])
  })

  it("sends nothing, not even to the Home Chat, when the item's chat can't be reached", async () => {
    setStructuredAgentSessionHost(null)
    // Without the session host the real lookup finds no bot for any chat.
    vi.spyOn(botSessionTabsMock, 'botOfSession').mockReturnValue(null)
    await expect(send({ chat: RANGER_THREAD })).rejects.toThrow('Ranger has no chat')
    expect(recipients()).toEqual([])
  })

  it.each([RANGER_CHAT, 'new'])(
    'sends nothing with --chat %s and names the chat that has the item',
    async (chat) => {
      await expect(send({ chat })).rejects.toThrow(`Item 1 is in chat:${RANGER_THREAD}`)
      expect(recipients()).toEqual([])
    }
  )
})
