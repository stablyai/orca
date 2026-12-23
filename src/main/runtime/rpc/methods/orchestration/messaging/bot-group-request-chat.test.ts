import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  sessionsOf,
  setupBotMail
} from './bot-recipient.test-fixture'
import { commentAsMaker } from '../../bots-items-maker-comment'
import { runningTurnItems } from '../federation/sending-bot-turn.test-fixture'

const RANGER_A1 = 'bot-group-member-ranger-a1'
const RANGER_A2 = 'bot-group-member-ranger-a2'
const DOCS_A1 = 'bot-group-member-docs-a1'

const peerScope = vi.hoisted(() => vi.fn())
vi.mock('../../../../../bots/bot-group-runtime', async (original) => {
  const actual = await original<typeof BotGroupRuntime>()
  return {
    ...actual,
    runtimeBotGroups: () => ({ peerScope, assertPeerScope: () => {}, noteMailed: () => {} })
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

  it("refuses --item with --chat naming the item's chat outside the room", async () => {
    const { uid } = docsHomeItem()
    const item = String(items.get(uid)!.number)
    await expect(handoff({ to: 'bot:Docs', item, chat: DOCS_CHAT })).rejects.toThrow(
      "That chat is Docs's outside this room"
    )
    expect(messages()).toEqual([])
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
