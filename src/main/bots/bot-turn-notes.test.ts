import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotAgent } from '../../shared/bot-types'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readBotActiveWork } from './bot-active-work-read'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import { localBotHomeFilesystem } from './bot-home'
import { botRecentChatsSection } from './bot-recent-chats'
import { botShareAsker } from './team-share/bot-share-chats'
import { createBotTurnAudience } from './bot-turn-audience'
import { createBotTurnContext } from './bot-turn-context'
import { createBotTurnNotes } from './bot-turn-notes'
import type { BotChatContextScope } from '../../shared/bots/bot-chat-context'
import type { BotWorkerSummary } from '../../shared/bots/bot-work-list'
import type { BotWorkAddress } from './bot-work-store'

const BOT = 'bot-1'
const OWNER_CHAT = '11111111-1111-4111-8111-111111111111'
const TEAMMATE_CHAT = '22222222-2222-4222-8222-222222222222'
const OTHER_OWNER_CHAT = '33333333-3333-4333-8333-333333333333'
const HOME_CHAT = '44444444-4444-4444-8444-444444444444'
const NOW = 1_800_000_000_000

let directory = ''
let db: OrchestrationDb
let items: BotItemsStore

const KIM_SHARE = {
  kind: 'account' as const,
  shareId: 'share-2',
  accountId: 'acct-2',
  name: 'Kim',
  email: 'kim@example.com',
  addedAt: 1
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-turn-notes-'))
  writeFileSync(join(directory, 'SOUL.md'), '# Bot\n')
  writeFileSync(join(directory, 'MEMORY.md'), '# Memory\n')
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  db.recordBotConversationActsFor(OWNER_CHAT, { actsFor: [...OWNER_ACTS_FOR] })
  // As a teammate's New chat records it (startBotShareSession).
  db.recordBotConversationActsFor(TEAMMATE_CHAT, {
    actsFor: [
      botShareAsker({ shares: [KIM_SHARE] }, { kind: 'bot-share', botId: BOT, accountId: 'acct-2' })
    ]
  })
  items = BotItemsStore.open(':memory:')
  for (const [chatId, title, actsForAccounts] of [
    [OWNER_CHAT, 'Owner invite delay', null],
    [TEAMMATE_CHAT, 'Teammate report draft', ['acct-2']]
  ] as const) {
    items.add(
      {
        ownerBotId: BOT,
        chatId,
        source: { kind: 'home', title: null },
        actsForAccounts,
        title,
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: BOT, chatId }
    )
  }
})
afterEach(() => {
  workers = []
  dispatchLinks = {}
  items.dispose()
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

// The runtime members the live-work read uses: the real item store, and no workers.
const runtime = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBotActiveWork reads only these members
  ({
    botItems: {
      store: () => ({
        list: async (query: Parameters<BotItemsStore['list']>[0]) => items.list(query)
      }),
      views: async (records: BotItemRecord[]) =>
        records.map((record) => ({
          ...record,
          links: dispatchLinks[record.title]
            ? [{ kind: 'dispatch' as const, ref: dispatchLinks[record.title]! }]
            : [],
          wait: null,
          chat: { id: record.chatId }
        }))
    },
    botWork: {
      listActive: async (
        _botId: string,
        keep?: (address: BotWorkAddress, dispatchId: string) => boolean,
        keepRead?: (address: BotWorkAddress, resolved: string, stored: string) => boolean
      ) =>
        workers
          .filter(({ address, summary, stored }) => {
            const storedId = stored ?? summary.dispatchId
            return (
              (!keep || keep(address, storedId)) &&
              (!keepRead || keepRead(address, summary.dispatchId, storedId))
            )
          })
          .map(({ summary }) => summary)
    }
  }) as never

let workers: { address: BotWorkAddress; summary: BotWorkerSummary; stored?: string }[] = []
// Item title -> the dispatch it links, as the item views report it.
let dispatchLinks: Record<string, string> = {}
const worker = (chatId: string, title: string) => ({
  address: { source: 'chat' as const, externalId: chatId },
  summary: {
    id: `row-${title}`,
    title,
    agent: 'claude',
    state: 'working' as const,
    dispatchId: `dispatch-${title}`,
    workspace: null,
    server: null,
    pr: null,
    startedAt: NOW,
    source: { source: 'app' as const, title: null }
  }
})

async function turnText(
  sessionId: string,
  typedBy?: AgentJournalMessageItem['typedBy'],
  {
    agent,
    recentTitle = 'Owner debugging chat',
    chatContext
  }: { agent?: BotAgent; recentTitle?: string; chatContext?: BotChatContextScope } = {}
): Promise<string> {
  const notes = createBotTurnNotes({
    audience: createBotTurnAudience({
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db,
      listAutomationRuns: () => [],
      showAutomation: () => {
        throw new Error('none')
      },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    }),
    agent: () => agent,
    recentChats: async (_botId, _sessionId, sessionAgent) =>
      botRecentChatsSection(
        'Bot',
        [
          {
            id: OWNER_CHAT,
            title: recentTitle,
            lastActivityAt: NOW - 60_000,
            lastSaid: 'Owner reply',
            workers: [],
            self: false
          }
        ],
        NOW,
        sessionAgent
      ),
    activeWork: (botId, scope, turn) => readBotActiveWork(runtime(), botId, scope, turn),
    bot: () => ({ shares: [KIM_SHARE] }),
    // Each fixture chat is its own session.
    routeIdleItems: () => (chatId) => chatId,
    ...(chatContext ? { chatContext: () => chatContext } : {})
  })
  const context = createBotTurnContext(
    localBotHomeFilesystem,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    notes.recentChats,
    notes.turnNote
  )
  context.launched(
    sessionId,
    BOT,
    directory,
    { soul: '# Bot\n', memory: '# Memory\n' },
    true,
    {
      block: '',
      name: 'Bot',
      delivered: true,
      rebuilt: false,
      recorded: null
    },
    false
  )
  const hi: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'hi' }],
    ...(typedBy ? { typedBy } : {})
  }
  const plan = await context.plan(sessionId, hi, undefined)
  return plan?.text ?? ''
}

it("tells a teammate's turn who asks, and lists each person only their own items", async () => {
  const teammate = await turnText(TEAMMATE_CHAT)
  expect(teammate).toContain('"Kim"')
  expect(teammate).toContain('not your owner')
  expect(teammate).toContain('Teammate report draft')
  for (const owners of ['Owner invite delay', 'Owner debugging chat']) {
    expect(teammate).not.toContain(owners)
  }

  const owner = await turnText(OWNER_CHAT)
  expect(owner).toContain('Owner invite delay')
  expect(owner).toContain('Owner debugging chat')
  expect(owner).not.toContain('Teammate report draft')
  expect(owner).not.toContain('not your owner')
})

// An invited person with no linked Orca account is a guest: not a teammate, and not the owner.
it.each([
  { who: 'a Feishu/Lark guest', source: 'lark', role: 'member', hearsOwnerChats: false },
  { who: 'a Slack guest', source: 'slack', role: 'member', hearsOwnerChats: false },
  { who: 'a Discord guest', source: 'discord', role: 'member', hearsOwnerChats: false },
  { who: 'a Telegram guest', source: 'telegram', role: 'member', hearsOwnerChats: false },
  { who: 'a GitHub guest', source: 'github', role: 'member', hearsOwnerChats: false },
  { who: 'the owner on Slack', source: 'slack', role: 'owner', hearsOwnerChats: true },
  {
    who: 'a linked Slack teammate',
    source: 'slack',
    role: 'member',
    viaAccount: 'acct-2',
    hearsOwnerChats: false
  }
] as const)("$who hears the owner's other chats: $hearsOwnerChats", async (row) => {
  const chat = '33333333-3333-4333-8333-333333333333'
  const viaAccount = 'viaAccount' in row ? row.viaAccount : undefined
  db.recordBotConversationActsFor(chat, {
    actsFor: [
      {
        kind: 'person',
        source: row.source,
        userId: 'user-maya',
        name: 'Maya',
        workspaceId: 'workspace-1',
        role: row.role,
        placeKind: 'channel',
        ...(viaAccount ? { viaAccount } : {})
      }
    ]
  })
  const text = await turnText(chat)
  expect(text.includes('Owner debugging chat')).toBe(row.hearsOwnerChats)
  expect(text.includes('Owner reply')).toBe(row.hearsOwnerChats)
  expect(text.includes('a teammate your owner shared you with')).toBe(viaAccount !== undefined)
})

// Teammates open and reply in anyone's chat: the agent hears who typed each message, as the host
// stamped it, never only whose chat it is.
it('names the typist of a message that is not whom the chat is for', async () => {
  const kim = { by: 'device' as const, deviceId: 'kim-desk', accountId: 'acct-2', own: false }
  const inOwners = await turnText(OWNER_CHAT, kim)
  expect(inOwners).toContain('this message is from "Kim"')
  expect(inOwners).toContain('not your owner')

  // The owner at the host's window, or on a phone or computer of their own account.
  const ownPhone = {
    by: 'device' as const,
    deviceId: 'owner-phone',
    accountId: 'acct-owner',
    own: true
  }
  for (const owner of [{ by: 'host' as const }, ownPhone]) {
    const ownerInKims = await turnText(TEAMMATE_CHAT, owner)
    expect(ownerInKims).toContain('this message is from your owner, in "Kim"\'s chat')
    expect(ownerInKims).not.toContain('Messages here are from')
  }

  // Kim in her own chat, and an unstamped message: the chat's own line, as before.
  expect(await turnText(TEAMMATE_CHAT, kim)).toContain('Messages here are from "Kim"')
  expect(await turnText(OWNER_CHAT)).not.toContain('not your owner')
})

// Codex selects a skill from any `$name` in a turn, quoted or not, and the recent chats and live
// work reach it as one turn.
it("keeps a recent chat's and an item's `$name` from naming a Codex skill", async () => {
  items.add(
    {
      ownerBotId: BOT,
      chatId: OWNER_CHAT,
      source: { kind: 'home', title: null },
      actsForAccounts: null,
      title: 'Notes on $sample-orchard',
      status: 'working',
      links: []
    },
    { kind: 'bot', botId: BOT, chatId: OWNER_CHAT }
  )
  const recentTitle = 'Planning $sample-harvest'
  const codex = await turnText(OWNER_CHAT, undefined, { agent: 'codex', recentTitle })
  expect(codex).toContain('Notes on \\u0024sample-orchard')
  expect(codex).toContain('Planning \\u0024sample-harvest')
  expect(codex).not.toContain('$sample-')

  const claude = await turnText(OWNER_CHAT, undefined, { agent: 'claude', recentTitle })
  expect(claude).toContain('"Notes on $sample-orchard"')
  expect(claude).toContain('"Planning $sample-harvest"')
})

it("narrows only an owner chat's context to its own items or nothing, and leaves the default as it was", async () => {
  items.add(
    {
      ownerBotId: BOT,
      chatId: OTHER_OWNER_CHAT,
      source: { kind: 'home', title: null },
      actsForAccounts: null,
      title: 'Owner other topic',
      status: 'working',
      links: []
    },
    { kind: 'bot', botId: BOT, chatId: OTHER_OWNER_CHAT }
  )
  // A handoff this chat made to the Home Chat is one it was involved in.
  items.add(
    {
      ownerBotId: BOT,
      chatId: HOME_CHAT,
      source: { kind: 'home', title: null },
      madeBy: { botId: BOT, chatId: OWNER_CHAT },
      actsForAccounts: null,
      title: 'Handed to Home',
      status: 'working',
      links: []
    },
    { kind: 'bot', botId: BOT, chatId: HOME_CHAT }
  )
  workers = [worker(OWNER_CHAT, 'Worker from here'), worker(OTHER_OWNER_CHAT, 'Worker from there')]
  const all = await turnText(OWNER_CHAT)
  expect(all).toBe(await turnText(OWNER_CHAT, undefined, { chatContext: 'all' }))
  for (const shown of [
    'Owner invite delay',
    'Owner other topic',
    'Owner debugging chat',
    'Worker from there'
  ]) {
    expect(all).toContain(shown)
  }
  expect(all).not.toContain('your owner set this chat')

  const own = await turnText(OWNER_CHAT, undefined, { chatContext: 'own' })
  for (const shown of ['Owner invite delay', 'Handed to Home', 'Worker from here']) {
    expect(own).toContain(shown)
  }
  expect(own).toContain('your owner set this chat to hear only')
  for (const hidden of [
    'Owner other topic',
    'Owner debugging chat',
    'Teammate report draft',
    'Worker from there'
  ]) {
    expect(own).not.toContain(hidden)
  }

  const none = await turnText(OWNER_CHAT, undefined, { chatContext: 'none' })
  expect(none).toContain('your owner set this chat apart')
  for (const hidden of ['Owner invite delay', 'Owner other topic', 'Owner debugging chat']) {
    expect(none).not.toContain(hidden)
  }

  // A teammate's chat is scoped by whom it is for, never by the owner's choice.
  const teammate = await turnText(TEAMMATE_CHAT, undefined, { chatContext: 'none' })
  expect(teammate).toContain('Teammate report draft')
  expect(teammate).not.toContain('your owner set this chat')
})

it('keeps, for an own chat, a worker another chat started when it is linked to one of its items', async () => {
  // Newer items push the linked one past what the read lists, so only the worker can show it.
  for (let n = 0; n < 13; n++) {
    items.add(
      {
        ownerBotId: BOT,
        chatId: OWNER_CHAT,
        source: { kind: 'home', title: null },
        actsForAccounts: null,
        title: `Newer item ${n}`,
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: BOT, chatId: OWNER_CHAT }
    )
  }
  workers = [worker(OTHER_OWNER_CHAT, 'Linked worker'), worker(OTHER_OWNER_CHAT, 'Stranger')]
  dispatchLinks = { 'Owner invite delay': 'dispatch-Linked worker' }
  const own = await turnText(OWNER_CHAT, undefined, { chatContext: 'own' })
  expect(own).toContain('Linked worker')
  expect(own).not.toContain('Stranger')
})

describe('an own chat keeps the workers linked to its items', () => {
  const addItems = (count: number, status: 'working' | 'planned', prefix: string) => {
    for (let n = 0; n < count; n++) {
      items.add(
        {
          ownerBotId: BOT,
          chatId: OWNER_CHAT,
          source: { kind: 'home', title: null },
          actsForAccounts: null,
          title: `${prefix} ${n}`,
          status,
          links: []
        },
        { kind: 'bot', botId: BOT, chatId: OWNER_CHAT }
      )
    }
  }

  it('through a Planned item', async () => {
    addItems(1, 'planned', 'Parked')
    workers = [worker(OTHER_OWNER_CHAT, 'Parked worker')]
    dispatchLinks = { 'Parked 0': 'dispatch-Parked worker' }
    expect(await turnText(OWNER_CHAT, undefined, { chatContext: 'own' })).toContain('Parked worker')
  })

  it('through an item past the first page of reads', async () => {
    // 101 working items: the linked one is the oldest, past a 100-item page and the 12-row read.
    addItems(101, 'working', 'Busy')
    workers = [worker(OTHER_OWNER_CHAT, 'Deep worker')]
    dispatchLinks = { 'Busy 0': 'dispatch-Deep worker' }
    expect(await turnText(OWNER_CHAT, undefined, { chatContext: 'own' })).toContain('Deep worker')
  })

  it('when the item links a follow-up and the row stored the first Dispatch', async () => {
    addItems(13, 'working', 'Newer')
    workers = [{ ...worker(OTHER_OWNER_CHAT, 'Followed up'), stored: 'dispatch-first' }]
    dispatchLinks = { 'Newer 0': 'dispatch-Followed up' }
    expect(await turnText(OWNER_CHAT, undefined, { chatContext: 'own' })).toContain('Followed up')
  })
})
