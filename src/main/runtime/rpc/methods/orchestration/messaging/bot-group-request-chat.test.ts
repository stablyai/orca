import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import type * as BotGroupRuntime from '../../../../../bots/bot-group-runtime'
import type * as BotsChats from '../../bots-chats'
import {
  caller,
  DOCS_CHAT,
  journals,
  memoryBotItemsRemote,
  RANGER_CHAT,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail
} from './bot-recipient.test-fixture'
import { commentAsMaker } from '../../bots-items-maker-comment'
import { runningTurnItems } from '../federation/sending-bot-turn.test-fixture'

const RANGER_A1 = 'bot-group-member-ranger-a1'
const RANGER_A2 = 'bot-group-member-ranger-a2'
const DOCS_A1 = 'bot-group-member-docs-a1'

const peerScope = vi.hoisted(() => vi.fn())
// Each member session's seat; none for a session outside every room.
const seats = vi.hoisted((): Record<string, string> => ({}))
// Runs after each seat lookup, so a test can take the seat away mid-send.
const afterSeatRead = vi.hoisted(() => ({ run: (): void => {} }))
vi.mock('../../../../../bots/bot-group-runtime', async (original) => {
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
vi.mock('../../bots-chats', async (original) => ({
  ...(await original<typeof BotsChats>()),
  botChatTakingMail: async (_runtime: unknown, _bot: unknown, id: string) => ({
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

// Ranger is in rooms a1 and a2, Docs in a1; Ranger asks from a1, so a1's members are the targets.
describe("a group member's request names a chat", () => {
  const harness = createOrchestrationRpcHarness()
  const fixtureSessions = { ranger: sessionsOf.ranger!, docs: sessionsOf.docs! }
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore

  beforeEach(() => {
    mail = setupBotMail(harness)
    sessionsOf.ranger = [...fixtureSessions.ranger, RANGER_A1, RANGER_A2]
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
    vi.spyOn(mail.runtime.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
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

  it.each([
    ['--chat: its own chat in another room', { to: 'bot:Ranger', chat: RANGER_A2 }],
    ["--chat: a room-mate's Home Chat", { to: 'bot:Docs', chat: DOCS_CHAT }],
    ["an address: a room-mate's Home Chat", { to: `orca_session_id:${DOCS_CHAT}` }]
  ])('refuses %s instead of mailing the room member', async (_, params) => {
    await expect(handoff(params)).rejects.toThrow(
      /That chat is (Ranger|Docs)'s outside this room, and from here only \1's chat in this room can be reached\. Nothing was sent/
    )
    expect(messages()).toEqual([])
    expect(mail.runtime.notifyMessageArrived).not.toHaveBeenCalled()
  })

  it('refuses a handoff to itself by name, which would land in the chat it sends from', async () => {
    await expect(handoff({ to: 'bot:Ranger' })).rejects.toThrow(
      'You are already in that chat; nothing was sent. Do the work here.'
    )
    expect(messages()).toEqual([])
    expect(mail.db.db.prepare('SELECT 1 FROM bot_requests').all()).toEqual([])
  })

  it("still delivers when --chat names the room-mate's chat in this room", async () => {
    await handoff({ to: 'bot:Docs', chat: DOCS_A1 })
    expect(messages()).toEqual([{ to_handle: `orca_session_id:${DOCS_A1}` }])
  })

  it('sends one message for the same handoff by name and then by --chat its room chat', async () => {
    const opener = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'ask Docs' }] }
    journals[RANGER_A1] = runningTurnItems(opener)
    await handoff({ to: 'bot:Docs' })
    await handoff({ to: 'bot:Docs', chat: DOCS_A1 })
    expect(messages()).toEqual([{ to_handle: `orca_session_id:${DOCS_A1}` }])
  })

  const docsHomeItem = (madeBy?: { botId: string; chatId: string }) =>
    items.add(
      {
        ownerBotId: 'docs',
        chatId: DOCS_CHAT,
        source: { kind: 'thread', title: null },
        title: 'Fix the install docs',
        status: 'working',
        links: [],
        ...(madeBy ? { madeBy } : {})
      },
      { kind: 'bot', botId: 'docs', chatId: DOCS_CHAT }
    )

  it("delivers --item to the room-mate in this room, the item's chat elsewhere", async () => {
    const { uid } = docsHomeItem()
    await handoff({ to: 'bot:Docs', item: String(items.get(uid)!.number) })
    expect(messages()).toEqual([{ to_handle: `orca_session_id:${DOCS_A1}` }])
    expect(mail.db.db.prepare('SELECT record FROM bot_requests').get()).toEqual({
      record: expect.stringContaining(`"item":"${uid}"`)
    })
  })

  // The maker never named that chat, so the comment is stored and its mail goes to the room, as before.
  it("stores a maker's comment on an item whose chat is outside the room", async () => {
    const { uid } = docsHomeItem({ botId: 'ranger', chatId: RANGER_A2 })
    const comment = vi.spyOn(items, 'comment')
    const ranger = mail.bots.find((bot) => bot.id === 'ranger')!
    const writer = {
      bot: ranger,
      actor: { kind: 'bot' as const, botId: 'ranger', chatId: RANGER_A1 },
      sessionId: RANGER_A1,
      source: { kind: 'thread' as const, title: null },
      actsForAccounts: null
    }
    await commentAsMaker(
      { runtime: mail.runtime, orchestrationCaller: caller(RANGER_A1) },
      writer,
      items.get(uid)!,
      'Use the new install path.'
    )
    expect(comment).toHaveBeenCalledWith(uid, 'Use the new install path.', writer.actor, [])
    expect(comment.mock.results[0]).toMatchObject({ type: 'return' })
    expect(messages()).toEqual([{ to_handle: `orca_session_id:${DOCS_A1}` }])
  })
})

// #46205: a bot speaks in its own room seat from its other chats; no one else reaches that seat.
describe('mail to a room member from outside the room', () => {
  const harness = createOrchestrationRpcHarness()
  const fixtureSessions = { ranger: sessionsOf.ranger! }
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

  it("is delivered from the same bot's Home Chat as that bot's own request", async () => {
    await toSeat(RANGER_CHAT)
    expect(requests()).toEqual([
      { record: expect.stringContaining('"fromBotId":"ranger","fromBotName":"Ranger"') }
    ])
    expect(requests()).toEqual([{ record: expect.not.stringContaining('"group":') }])
    expect(peerScope).not.toHaveBeenCalled()
  })

  it.each([
    ["another bot's chat", DOCS_CHAT, /accept peer requests only from current members/],
    ['a session of no bot', 'not-a-bot-session', /accept peer requests only from current members/]
  ])('is refused from %s, storing nothing', async (_, from, refusal) => {
    await expect(toSeat(from)).rejects.toThrow(refusal)
    expect(requests()).toEqual([])
    expect(mail.runtime.notifyMessageArrived).not.toHaveBeenCalled()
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
    mail.db.recordBotConversationActsFor(RANGER_THREAD, {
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

  it("is refused from another bot by the address of a Run the seat's chat coordinates", async () => {
    const run = mail.db.createRun({
      objective: 'room work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: testOrcaSessionId(RANGER_A1)
    })
    await expect(
      mail.send(DOCS_CHAT, { type: 'handoff', body: 'b', to: `run:${run.id}` })
    ).rejects.toThrow(/accept peer requests only from current members/)
    expect(requests()).toEqual([])
  })

  it('is refused when the bot leaves the room while the send is being admitted', async () => {
    afterSeatRead.run = () => delete seats[RANGER_A1]
    await expect(toSeat(RANGER_CHAT)).rejects.toThrow(
      'This bot is no longer a member of the group.'
    )
    expect(requests()).toEqual([])
  })

  it('is refused once the bot has left the room', async () => {
    delete seats[RANGER_A1]
    await expect(toSeat(RANGER_CHAT)).rejects.toThrow(
      'This bot is no longer a member of the group.'
    )
    expect(requests()).toEqual([])
  })
})
