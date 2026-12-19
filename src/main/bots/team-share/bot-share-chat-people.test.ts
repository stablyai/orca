// Whose chat the owner's list says each one is, from Orca's acts-for record alone: a teammate's own
// chat names them, the owner's and an unrecorded (older) chat name no one, and nothing is stored.
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import type { BotRequestAsker } from '../../../shared/bots/bot-acts-for'
import type { BotChatTreeChat } from '../../../shared/bots/bot-chat-tree'
import { BotChatTreeReadSchema } from '../../../shared/bots/bot-chat-tree-schema'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BOT_TEAMMATE_FALLBACK_NAME, botHomePlaceholderId } from '../../../shared/bots/bot-home-of'
import { botHomeOfChat, botHomesOfChats } from '../bot-conversation-acts-for'
import { botChatsOfPerson, withBotChatPeople } from './bot-share-chats'
import { searchBotChats } from '../bot-chat-search-host'
import { makeTestBot } from '../bot.test-fixture'
import { NO_HOME_CHAT_ID } from '../../../shared/bots/bot-chat-tree-model'
import { OWNER_UNMADE_HOME_ID } from '../bot-chat-tree-viewer'
import { botChatWhose, botPeoplePicker, botPersonPick } from '../../../shared/bots/bot-chat-people'
import { botChatListView } from '../../../shared/bots/bot-chat-tree-view'

const SHARES: NonNullable<Bot['shares']> = [
  {
    kind: 'account',
    shareId: 's1',
    accountId: 'acc-alice',
    name: 'Alice Park',
    email: 'alice@x.dev',
    addedAt: 1
  },
  { kind: 'account', shareId: 's2', accountId: 'acc-bo', email: 'bo@x.dev', addedAt: 1 },
  { kind: 'invite', shareId: 's3', email: 'eli@x.dev', addedAt: 1 }
]
const orcaPerson = (userId: string): BotRequestAsker => ({
  kind: 'person',
  source: 'orca',
  userId,
  workspaceId: null,
  role: 'member'
})
const RECORDS: Record<string, BotRequestAsker[]> = {
  own: [{ kind: 'owner' }],
  alice: [orcaPerson('acc-alice')],
  // Bo asked in Slack, through the Slack login linked to their Orca account.
  boSlack: [
    {
      kind: 'person',
      source: 'slack',
      userId: 'U_BO',
      workspaceId: 'T1',
      role: 'member',
      viaAccount: 'acc-bo'
    }
  ],
  both: [orcaPerson('acc-alice'), orcaPerson('acc-bo')],
  stranger: [orcaPerson('acc-gone')]
}

// The real database, so the one batched read is the query that runs.
function sources() {
  const db = new OrchestrationDb(':memory:')
  for (const [id, actsFor] of Object.entries(RECORDS)) {
    db.recordBotConversationActsFor(id, { actsFor })
  }
  return {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    listAutomationRuns: () => [],
    showAutomation: () => {
      throw new Error('gone')
    }
  }
}

const chat = (chatId: string): BotChatTreeChat => ({
  chatId,
  title: chatId,
  origin: 'side',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0
})

describe('whose chat each of the owner’s chats is', () => {
  const ids = ['own', 'alice', 'boSlack', 'both', 'stranger', 'unrecorded']
  const people = (shares: Bot['shares']) =>
    withBotChatPeople(sources(), { shares }, { chats: ids.map(chat) }).chats.map(botChatWhose)
  const NAMELESS = BOT_TEAMMATE_FALLBACK_NAME

  it('names a teammate by their display name else email; several people, the owner; a removed one, fallback', () => {
    expect(people(SHARES)).toEqual([
      'owner',
      { accountId: 'acc-alice', name: 'Alice Park' },
      { accountId: 'acc-bo', name: 'bo@x.dev' },
      'owner',
      { accountId: 'acc-gone', name: NAMELESS },
      'owner'
    ])
  })

  it('names the person of a Home not made yet, a declined share’s too', () => {
    const declined = SHARES.map((share) =>
      share.kind === 'account' && share.accountId === 'acc-alice'
        ? { ...share, declinedAt: 2 }
        : share
    )
    const read = withBotChatPeople(
      sources(),
      { shares: declined },
      {
        chats: [chat(botHomePlaceholderId('acc-bo')), chat(botHomePlaceholderId('acc-alice'))]
      }
    )
    expect(read.chats.map((entry) => botChatWhose(entry))).toEqual([
      { accountId: 'acc-bo', name: 'bo@x.dev' },
      { accountId: 'acc-alice', name: expect.any(String) }
    ])
  })

  it('reads each chat’s id as its viewer has it: their own Home not made yet is theirs', () => {
    const read = withBotChatPeople(
      sources(),
      { shares: SHARES },
      {
        chats: [
          chat(NO_HOME_CHAT_ID),
          chat(OWNER_UNMADE_HOME_ID),
          chat(botHomePlaceholderId('acc-bo'))
        ]
      },
      { accountId: 'acc-alice' }
    )
    expect(read.chats.map((entry) => entry.person)).toEqual([
      { accountId: 'acc-alice', name: 'Alice Park' },
      undefined,
      { accountId: 'acc-bo', name: 'bo@x.dev' }
    ])
  })

  it('answers one chat the way the batched read answers it', () => {
    const src = sources()
    const bot = { shares: SHARES }
    const roots = [...ids, botHomePlaceholderId('acc-bo'), botHomePlaceholderId('acc-gone')]
    const batched = botHomesOfChats(src, bot, roots)
    expect(roots.map((root) => botHomeOfChat(src, bot, root))).toEqual(
      roots.map((root) => batched.get(root))
    )
  })

  it('leaves an unshared bot’s chats as they were', () => {
    const read = { chats: ids.map(chat) }
    expect(withBotChatPeople(sources(), { shares: [] }, read)).toBe(read)
  })

  it('reads a host’s chat from before people were named, and keeps the name from a newer one', () => {
    const parsed = BotChatTreeReadSchema.parse({
      chats: [
        chat('old'),
        { ...chat('new'), person: { accountId: 'acc-alice', name: 'Alice Park' } }
      ],
      workspaceChats: {}
    })
    expect(parsed.chats.map((entry) => entry.person)).toEqual([
      undefined,
      { accountId: 'acc-alice', name: 'Alice Park' }
    ])
  })
})

describe('whose chats the Chats tab opens on', () => {
  const ids = ['own', 'alice', 'boSlack', 'unrecorded']
  // Alice's copy of the agent, as her host lists it to her.
  const ALICES_COPY = {
    shareViewer: {
      accountId: 'acc-alice',
      ownerName: 'Sam',
      teammates: [
        { accountId: 'acc-alice', name: 'Alice Park' },
        { accountId: 'acc-bo', name: 'Bo' }
      ]
    }
  }
  const shown = (copy: Parameters<typeof botPeoplePicker>[0], viewer?: { accountId: string }) => {
    const read = withBotChatPeople(sources(), { shares: SHARES }, { chats: ids.map(chat) }, viewer)
    const entries = botPeoplePicker(copy, null)
    const list = (pick: ReturnType<typeof botPersonPick>) =>
      botChatListView(read.chats, { steps: 0, query: '', search: null, pick }).found.map(
        (hit) => hit.chat.chatId
      )
    return {
      hasFilter: entries !== null,
      byDefault: list(botPersonPick(entries, null)),
      everyone: list({ kind: 'everyone' })
    }
  }

  it("opens on the owner's own chats, an unrecorded chat among them, and lists all on Everyone", () => {
    expect(shown({ shares: SHARES })).toEqual({
      hasFilter: true,
      byDefault: ['own', 'unrecorded'],
      everyone: ids
    })
  })

  it('gives a teammate the filter too, opened on their own chats alone', () => {
    expect(shown(ALICES_COPY, { accountId: 'acc-alice' })).toEqual({
      hasFilter: true,
      byDefault: ['alice'],
      everyone: ids
    })
  })
})

describe('a search of one person’s chats', () => {
  it('finds theirs past more matches of others than the limit holds', async () => {
    const src = sources()
    // Thirty of the owner's matches, unrecorded, come before Alice's one.
    const chats = [...Array.from({ length: 30 }, (_, i) => chat(`fix ${i}`)), chat('alice')]
    const tree = {
      chats: chats.map((entry) => ({ ...entry, title: 'fix it' })),
      workspaceChats: {}
    }
    const search = (person?: string | null) =>
      searchBotChats(
        {
          bots: () => [makeTestBot({ id: 'bot-1', shares: SHARES })],
          treeParts: async () => ({
            tree,
            handedWorkspaces: new Set(),
            placed: [],
            workerChats: [],
            rootOf: (id) => id
          }),
          contentMatches: async () => [],
          dispatchWorkers: async () => []
        },
        { botId: 'bot-1', query: 'fix', limit: 30 },
        { person: { accountId: 'acc-alice' } },
        botChatsOfPerson(src, { shares: SHARES }, { accountId: 'acc-alice' }, person)
      )
    const mine = await search('acc-alice')
    expect([mine.chats.map((entry) => entry.chatId), mine.more]).toEqual([['alice'], 0])
    const owners = await search(null)
    expect([owners.chats.length, owners.more]).toEqual([30, 0])
    const everyone = await search()
    expect([everyone.chats.length, everyone.more]).toEqual([30, 1])
  })
})
