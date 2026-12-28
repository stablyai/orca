import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { BotAgent } from '../../../shared/bot-types'
import { OWNER_ACTS_FOR } from '../../../shared/bots/access/bot-acts-for'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { restartContinuationBody } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-continuation-envelope'
import { structuredAgentSessionRideAlong } from '../../native-chat/agent-session-wire/structured-agent-session-ride-along'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readBotActiveWork } from '../work/bot-active-work-read'
import type { BotItemRecord } from '../items/bot-items-schema'
import { botIdleItemsNote } from '../items/bot-idle-items-note'
import { BotItemsStore } from '../items/bot-items-store'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { botRecentChatsSection } from '../chats/bot-recent-chats'
import { botShareAsker } from '../team-share/bot-share-chats'
import { createBotTurnAudience } from './bot-turn-audience'
import { createBotTurnContext } from './bot-turn-context'
import { createBotTurnNotes } from './bot-turn-notes'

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
  db.botConversationActsFor.recordBotConversationActsFor(OWNER_CHAT, {
    actsFor: [...OWNER_ACTS_FOR]
  })
  // As a teammate's New chat records it (startBotShareSession).
  db.botConversationActsFor.recordBotConversationActsFor(TEAMMATE_CHAT, {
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

const HI: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hi' }]
}

function launchedContext(
  sessionId: string,
  { agent, recentTitle = 'Owner debugging chat' }: { agent?: BotAgent; recentTitle?: string } = {}
) {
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
    choices: () => BOT_WORK_CHOICE_DEFAULTS,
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
  return context
}

async function turnText(
  sessionId: string,
  typedBy?: AgentJournalMessageItem['typedBy'],
  options?: Parameters<typeof launchedContext>[1]
): Promise<string> {
  const plan = await launchedContext(sessionId, options).plan(
    sessionId,
    { ...HI, ...(typedBy ? { typedBy } : {}) },
    undefined
  )
  return plan?.text ?? ''
}

it.each<{ turn: string; message: AgentJournalMessageItem; personal: boolean }>([
  {
    turn: "a worker's mail",
    message: { ...HI, from: { kind: 'agent', senders: [], orchestration: null } },
    personal: false
  },
  {
    turn: 'a continue after a restart',
    message: restartContinuationBody({ activity: { state: 'working', prompts: [], tasks: [] } }),
    personal: false
  },
  {
    turn: 'a continue after a usage limit',
    message: {
      ...HI,
      blocks: [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
    },
    personal: false
  },
  {
    turn: "a connected app's event",
    message: { ...HI, origin: 'connector', memorySource: 'GitHub acme/app' },
    personal: true
  },
  {
    turn: "a teammate's message",
    message: {
      ...HI,
      typedBy: { by: 'device', deviceId: 'device-kim', accountId: 'acct-2', own: false }
    },
    personal: true
  }
])("lists an open question for the owner's message even after $turn listed it", async (row) => {
  const [item] = items.list({
    botId: BOT,
    statuses: ['working'],
    chatIds: [OWNER_CHAT],
    limit: 1
  }).items
  items.set(
    item.uid,
    { status: 'needs_you', ask: { questions: [{ prompt: 'Send it today?', options: [] }] } },
    { kind: 'bot', botId: BOT, chatId: OWNER_CHAT }
  )
  const turnContext = launchedContext(OWNER_CHAT)
  // Sent as a chat sends it, so the test covers what the ride-along says of the sender.
  const listsQuestion = async (message: AgentJournalMessageItem, personal: boolean) => {
    const rideAlong = structuredAgentSessionRideAlong(
      {
        sessionId: OWNER_CHAT,
        turnContext,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send with no replaced history reads only these notes
        journal: {
          reads: { automationResultNotes: async () => ({ items: [], submissions: [] }) }
        } as never
      },
      {
        clientMessageId: 'send',
        fence: 1,
        payloadFingerprint: 'fingerprint',
        dispatchState: 'pending',
        providerItemId: null,
        reason: null,
        submittedAt: NOW,
        resolvedAt: null
      },
      message
    )
    await rideAlong.claim(1, AGENT_JOURNAL_THREAD_SCOPE, personal)
    const sent = JSON.stringify(rideAlong.outgoing(message))
    await rideAlong.taken(1)
    return sent.includes('Needs you from this chat')
  }
  // The other turn lists it too: an answer sent while it runs joins that turn without a note.
  expect(await listsQuestion(row.message, row.personal)).toBe(true)
  expect(await listsQuestion(row.message, row.personal)).toBe(false)
  // An image goes with the launch update, words with the plan; either is the owner's answer.
  const image = { ...HI, blocks: [{ type: 'image-ref' as const, path: '/tmp/answer.png' }] }
  expect(await listsQuestion(image, true)).toBe(true)
  expect(await listsQuestion(HI, true)).toBe(false)
})

it('keeps a saved idle reminder through later comments, until the item goes In progress again', async () => {
  const actor = { kind: 'bot' as const, botId: BOT, chatId: OWNER_CHAT }
  const scope = { items: { kind: 'people' as const, accounts: null }, workers: false }
  const [item] = items.list({
    botId: BOT,
    statuses: ['working'],
    chatIds: [OWNER_CHAT],
    limit: 1
  }).items
  const reminded = async (saved: string) => {
    const { idle } = await readBotActiveWork(runtime(), BOT, scope)
    return (
      botIdleItemsNote(
        new Map(),
        OWNER_CHAT,
        idle ?? [],
        (chat) => chat,
        saved,
        'set Needs you'
      ) !== null
    )
  }
  // As saved by hosts that remembered only the item's newest event.
  const savedNow = () => JSON.stringify([[item.number, `e${items.get(item.uid)?.lastEventId}`]])
  const added = savedNow()
  items.comment(item.uid, 'Still on it', actor)
  expect(await reminded(added)).toBe(false)

  items.set(item.uid, { status: 'waiting', note: 'the deploy' }, actor)
  items.set(item.uid, { status: 'working' }, actor)
  expect(await reminded(added)).toBe(true)
  const again = savedNow()
  items.comment(item.uid, 'Deployed', actor)
  expect(await reminded(again)).toBe(false)
})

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
  { who: 'another app', source: 'lark', role: null, hearsOwnerChats: false },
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
  db.botConversationActsFor.recordBotConversationActsFor(chat, {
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
