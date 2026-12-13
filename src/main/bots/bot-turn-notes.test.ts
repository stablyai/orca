import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotAgent } from '../../shared/bot-types'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readBotActiveWork } from './bot-active-work-read'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import { localBotHomeFilesystem } from './bot-home'
import { botRecentChatsSection, type BotRecentChat } from './bot-recent-chats'
import { botShareAsker } from './team-share/bot-share-chats'
import { createBotTurnAudience } from './bot-turn-audience'
import { createBotTurnContext } from './bot-turn-context'
import { createBotTurnNotes } from './bot-turn-notes'
import { TAKEN } from './bot-turn-rules.test-fixture'

const BOT = 'bot-1'
const OWNER_CHAT = '11111111-1111-4111-8111-111111111111'
const TEAMMATE_CHAT = '22222222-2222-4222-8222-222222222222'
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
        records.map((record) => ({ ...record, links: [], wait: null, chat: { id: record.chatId } }))
    },
    botWork: { listActive: async () => [] }
  }) as never

async function turnText(
  sessionId: string,
  typedBy?: AgentJournalMessageItem['typedBy'],
  { agent, recentTitle = 'Owner debugging chat' }: { agent?: BotAgent; recentTitle?: string } = {}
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
    activeWork: (botId, scope, sessionAgent) =>
      readBotActiveWork(runtime(), botId, scope, sessionAgent),
    bot: () => ({ shares: [KIM_SHARE] }),
    // Each fixture chat is its own session.
    routeIdleItems: () => (chatId) => chatId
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

it('does not re-inject unchanged recent chats when active work changes or stays idle', async () => {
  let recent: BotRecentChat[] = [
    {
      id: 'chat-a',
      title: 'Alpha chat',
      lastActivityAt: NOW - 60_000,
      lastSaid: 'Alpha reply',
      workers: [],
      self: false
    },
    {
      id: 'chat-b',
      title: 'Beta chat',
      lastActivityAt: NOW - 120_000,
      lastSaid: 'Beta reply',
      workers: [],
      self: false
    }
  ]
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
    agent: () => undefined,
    recentChats: async (_botId, _sessionId, sessionAgent, previous) =>
      botRecentChatsSection('Bot', recent, NOW, sessionAgent, previous),
    activeWork: (botId, scope, sessionAgent) =>
      readBotActiveWork(runtime(), botId, scope, sessionAgent),
    bot: () => ({ shares: [KIM_SHARE] }),
    routeIdleItems: () => () => null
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
    OWNER_CHAT,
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
    blocks: [{ type: 'text', text: 'hi' }]
  }

  // Turn 1: full recent chats + active work.
  const turn1 = await context.plan(OWNER_CHAT, hi, undefined)
  expect(turn1?.text).toContain('Alpha chat')
  expect(turn1?.text).toContain('Beta chat')
  expect(turn1?.text).toContain('Owner invite delay')
  turn1?.given(TAKEN)

  // Turn 2 still counts toward the owner reminder without repeating any text.
  const turn2 = await context.plan(OWNER_CHAT, hi, undefined)
  expect(turn2?.text).toBe('')
  turn2?.given(TAKEN)

  // Turn 3: only active work changes -> injects active work without repeating recent chats.
  items.add(
    {
      ownerBotId: BOT,
      chatId: OWNER_CHAT,
      source: { kind: 'home', title: null },
      actsForAccounts: null,
      title: 'Follow-up release',
      status: 'working',
      links: []
    },
    { kind: 'bot', botId: BOT, chatId: OWNER_CHAT }
  )
  const turn3 = await context.plan(OWNER_CHAT, hi, undefined)
  expect(turn3?.text).toContain('Follow-up release')
  expect(turn3?.text).not.toContain('Alpha chat')
  expect(turn3?.text).not.toContain('Beta chat')
  turn3?.given(TAKEN)

  // Turn 4: one recent chat updates -> injects only that chat's incremental diff.
  recent = [{ ...recent[0], lastSaid: 'Alpha updated' }, recent[1]]
  const turn4 = await context.plan(OWNER_CHAT, hi, undefined)
  expect(turn4?.text).toContain('Alpha updated')
  expect(turn4?.text).not.toContain('Beta chat')
  turn4?.given(TAKEN)

  // Turn 5: all chats leave the list, but the turn is not delivered -> retry still sends the drop.
  recent = []
  const undeliveredDrop = await context.plan(OWNER_CHAT, hi, undefined)
  expect(undeliveredDrop?.text).toContain('Alpha chat')
  expect(undeliveredDrop?.text).toContain('no longer listed in recent chats')

  const retriedDrop = await context.plan(OWNER_CHAT, hi, undefined)
  expect(retriedDrop?.text).toContain('Alpha chat')
  expect(retriedDrop?.text).toContain('no longer listed in recent chats')
  retriedDrop?.given(TAKEN)

  // Next turn while still empty: no repeated drop.
  expect((await context.plan(OWNER_CHAT, hi, undefined))?.text).toBe('')
})
