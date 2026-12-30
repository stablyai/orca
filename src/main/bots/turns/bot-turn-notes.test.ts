import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotAgent } from '#shared/bot-types'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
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
    parts: {
      bots: {
        botItems: {
          store: () => ({
            list: async (query: Parameters<BotItemsStore['list']>[0]) => items.list(query)
          }),
          views: async (records: BotItemRecord[]) =>
            records.map((record) => ({
              ...record,
              links: [],
              wait: null,
              chat: { id: record.chatId }
            }))
        },
        botWork: { listActive: async () => [] },
        records: { list: () => [] }
      }
    }
  }) as never

function turnNotes(agent?: BotAgent, recentTitle = 'Owner debugging chat') {
  return createBotTurnNotes({
    audience: createBotTurnAudience({
      parts: {
        orchestration: {
          getOrchestrationDb: () => db,
          getExistingOrchestrationDb: () => db
        },
        commands: {
          automations: {
            listRuns: () => [],
            show: () => {
              throw new Error('none')
            }
          }
        }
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
}

async function turnText(
  sessionId: string,
  typedBy?: AgentJournalMessageItem['typedBy'],
  {
    agent,
    recentTitle
  }: {
    agent?: BotAgent
    recentTitle?: string
  } = {}
): Promise<string> {
  const notes = turnNotes(agent, recentTitle)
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

// Losing the list on a message with the owner's words leaves their answer unrecorded.
it("lists the owner chat's open questions once, with the owner's words and not with agent mail", async () => {
  const [item] = items.list({
    botId: BOT,
    statuses: ['working'],
    chatIds: [OWNER_CHAT],
    limit: 1
  }).items
  items.set(
    item.uid,
    { status: 'needs_you', comment: 'Send the invites on Monday?' },
    { kind: 'bot', botId: BOT, chatId: OWNER_CHAT }
  )
  const entry = (from: string, ownerSourced?: true) => ({
    messageId: 'msg-1',
    runId: 'run-1',
    from,
    ...(ownerSourced ? { ownerSourced } : {})
  })
  const mail = (...messages: ReturnType<typeof entry>[]): AgentJournalMessageItem['from'] => ({
    kind: 'agent',
    senders: [],
    orchestration: {
      message: 'mail-notice',
      mailbox: 'run:run-1',
      dispatchId: null,
      messages
    }
  })
  const notes = turnNotes()
  const note = (
    from?: AgentJournalMessageItem['from'],
    extra: Partial<AgentJournalMessageItem> = {}
  ) =>
    notes.needsYouNote(OWNER_CHAT, BOT, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'hi' }],
      ...(from ? { from } : {}),
      ...extra
    })
  const list = 'your items in Needs you from this chat'
  const ownerItem = entry(BOT_ITEM_MAIL_SENDER, true)
  expect(await note(mail(entry('dispatch:ctx-1')))).toBeNull()
  expect(await note(mail(entry(BOT_ITEM_MAIL_SENDER)))).toBeNull()
  expect((await note(mail(ownerItem)))?.text).toContain(list)
  expect((await note(mail(ownerItem, entry(BOT_ITEM_MAIL_SENDER))))?.text).toContain(list)

  expect(await note(undefined, { typedBy: { by: 'agent' } })).toBeNull()
  const kim = { by: 'device' as const, deviceId: 'device-2', accountId: 'acct-2', own: false }
  expect(await note(undefined, { typedBy: kim })).toBeNull()

  const told = await note()
  expect(told?.text).toContain(list)
  told?.given()
  expect(await note()).toBeNull()
  notes.forgetNeedsYou(OWNER_CHAT)
  expect((await note())?.text).toContain(list)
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
