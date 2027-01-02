import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import type * as BotGroupRuntime from '../../../../../bots/groups/bot-group-runtime'
import type * as BotsChatReach from '../../bots/chats/chat-reach'
import {
  DOCS_CHAT,
  memoryBotItemsRemote,
  RANGER_CHAT,
  RANGER_THREAD,
  failureHeldChats,
  journals,
  message,
  sessionsOf,
  setupBotMail
} from './bot-recipient.test-fixture'

const RANGER_A1 = 'bot-group-member-ranger-a1'
const DOCS_A1 = 'bot-group-member-docs-a1'

const peerScope = vi.hoisted(() => vi.fn())
// Each member session's seat; none for a session outside every room.
const seats = vi.hoisted((): Record<string, string> => ({}))
// Runs after each seat lookup, so a test can take the seat away mid-send.
const afterSeatRead = vi.hoisted(() => ({ run: (): void => {} }))
vi.mock('../../../../../bots/groups/bot-group-runtime', async (original) => {
  const actual = await original<typeof BotGroupRuntime>()
  return {
    ...actual,
    runtimeBotGroups: () => ({
      peerScope,
      assertPeerScope: () => {},
      noteMailed: () => {},
      store: {
        memberOf: (sessionId: string) => {
          const botId = seats[sessionId]
          afterSeatRead.run()
          return botId ? { member: { botId, sessionId } } : null
        }
      }
    })
  }
})
// Every item's chat still takes mail.
vi.mock('../../bots/chats/chat-reach', async (original) => ({
  ...(await original<typeof BotsChatReach>()),
  botChatTakingMail: async (_runtime: unknown, _bot: unknown, id: string) => ({
    title: null,
    sessionId: id
  })
}))
vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/hosts/bot-structured-host',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

// #46205: a bot speaks in its own room seat from its other chats; no one else reaches that seat.
describe('mail to a room member from outside the room', () => {
  const harness = createOrchestrationRpcHarness()
  const fixtureSessions = { ranger: sessionsOf.ranger!, docs: sessionsOf.docs! }
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
    sessionsOf.ranger = [...fixtureSessions.ranger, RANGER_A1]
    seats[RANGER_A1] = 'ranger'
    peerScope.mockClear()
  })
  afterEach(() => {
    Object.assign(sessionsOf, fixtureSessions)
    delete seats[RANGER_A1]
    afterSeatRead.run = () => {}
    vi.restoreAllMocks()
    harness.cleanup()
  })

  const toSeat = (from: string) =>
    mail.send(from, { type: 'handoff', body: 'b', to: 'bot:Ranger', chat: RANGER_A1 })
  const requests = () => mail.db.db.prepare('SELECT record FROM bot_requests').all()

  it.each([
    ["another bot's chat", DOCS_CHAT, /accept peer requests only from current members/],
    ['a session of no bot', 'not-a-bot-session', /accept peer requests only from current members/]
  ])('is refused from %s, storing nothing', async (_, from, refusal) => {
    await expect(toSeat(from)).rejects.toThrow(refusal)
    expect(requests()).toEqual([])
    expect(mail.runtime.parts.mail.notifyMessageArrived).not.toHaveBeenCalled()
  })

  it("is refused from a teammate's chat of the same shared bot", async () => {
    mail.bots[0]!.shares = [
      {
        kind: 'account',
        shareId: 'share-alice',
        accountId: 'acct-alice',
        name: 'Alice',
        email: 'alice@example.com',
        addedAt: 1,
        acceptedAt: 2
      }
    ]
    mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, {
      actsFor: [
        {
          kind: 'person',
          source: 'orca',
          userId: 'acct-alice',
          name: 'Alice',
          workspaceId: null,
          role: 'member'
        }
      ]
    })
    await expect(toSeat(RANGER_THREAD)).rejects.toThrow(/own chats with its owner/)
    expect(requests()).toEqual([])
  })

  it('wakes a working member before it looks up what to tell the sender', async () => {
    const DOCS_A1 = 'bot-group-member-docs-a1'
    seats[DOCS_A1] = 'docs'
    sessionsOf.docs = [...fixtureSessions.docs, DOCS_A1]
    journals[RANGER_A1] = [message('ask')]
    const member = (botId: string, sessionId: string) => ({ botId, sessionId })
    peerScope.mockResolvedValueOnce({
      group: { id: 'group-1' },
      source: member('ranger', RANGER_A1),
      target: member('docs', DOCS_A1),
      rootRequestId: 'root',
      rootSequence: 1,
      originalHumanInstruction: 'ask'
    })
    const arrived = vi.mocked(mail.runtime.parts.mail.notifyMessageArrived)
    const wokenAtRead: number[] = []
    vi.spyOn(failureHeldChats, 'has').mockImplementation(() => {
      wokenAtRead.push(arrived.mock.calls.length)
      return true
    })
    const receipt = await mail.sent(RANGER_A1, { type: 'handoff', body: 'b', to: 'bot:Docs' })
    expect(wokenAtRead).toEqual([1])
    expect(receipt.message.id).toBeTruthy()
    // The room's seat is never named to the sender, only the room.
    expect(receipt.next).not.toContain(DOCS_A1)
  })

  it('names no internal id when a bot asks its own seat that a limit holds', async () => {
    failureHeldChats.add(RANGER_A1)
    const receipt = await mail.sent(RANGER_CHAT, {
      type: 'handoff',
      body: 'b',
      to: 'bot:Ranger',
      chat: RANGER_A1
    })
    expect(receipt.next).toContain('usage limit')
    expect(receipt.next).not.toContain(RANGER_A1)
  })

  it('is refused when the bot leaves the room while the send is being admitted', async () => {
    afterSeatRead.run = () => delete seats[RANGER_A1]
    await expect(toSeat(RANGER_CHAT)).rejects.toThrow(
      'This bot is no longer a member of the group.'
    )
    expect(requests()).toEqual([])
  })
})

// Ranger and Docs are in room a1; Ranger asks from there, so a1's members are the targets.
describe("a group member's request names a chat", () => {
  const harness = createOrchestrationRpcHarness()
  const fixtureSessions = { ranger: sessionsOf.ranger!, docs: sessionsOf.docs! }
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore

  beforeEach(() => {
    mail = setupBotMail(harness)
    sessionsOf.ranger = [...fixtureSessions.ranger, RANGER_A1]
    sessionsOf.docs = [...fixtureSessions.docs, DOCS_A1]
    peerScope.mockImplementation(async (_source: string, targetBotId: string) => ({
      group: { id: 'group-a1' },
      source: { sessionId: RANGER_A1 },
      target: { sessionId: targetBotId === 'docs' ? DOCS_A1 : RANGER_A1 },
      rootRequestId: 'root-1',
      rootSequence: 1,
      operationId: 'op-1',
      originalHumanInstruction: 'ship it'
    }))
    items = BotItemsStore.open(':memory:')
    vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
  })
  afterEach(() => {
    Object.assign(sessionsOf, fixtureSessions)
    items.dispose()
    vi.restoreAllMocks()
    harness.cleanup()
  })

  const handoff = (params: Record<string, unknown>) =>
    mail.send(RANGER_A1, { type: 'handoff', body: 'b', ...params })
  const messages = () => mail.db.db.prepare('SELECT to_handle FROM messages').all()

  const docsHomeItem = () =>
    items.add(
      {
        ownerBotId: 'docs',
        chatId: DOCS_CHAT,
        source: { kind: 'thread', title: null },
        title: 'Fix the install docs',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'docs', chatId: DOCS_CHAT }
    )

  it("refuses --item with --chat naming the item's chat outside the room", async () => {
    const { uid } = docsHomeItem()
    const item = String(items.get(uid)!.number)
    await expect(handoff({ to: 'bot:Docs', item, chat: DOCS_CHAT })).rejects.toThrow(
      "That chat is Docs's outside this room"
    )
    expect(messages()).toEqual([])
  })
})
