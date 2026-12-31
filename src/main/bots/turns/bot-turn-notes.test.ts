import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotAgent } from '#shared/bot-types'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import { botItemEventId } from '#shared/bots/items/bot-items'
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
          views: async (records: BotItemRecord[]) => {
            const rows = items.viewRows(records.map(({ uid }) => uid))
            return records.map((record) => {
              const question = rows.questions[record.uid]
              return {
                ...record,
                lastEventId: botItemEventId(record.lastEventId),
                links: [],
                wait: null,
                chat: { id: record.chatId },
                question: question
                  ? { eventId: botItemEventId(question.id), asked: { actor: question.actor } }
                  : null
              }
            })
          }
        },
        botWork: { listActive: async () => [] },
        records: { list: () => [] }
      }
    }
  }) as never

type ChatOptions = { agent?: BotAgent; recentTitle?: string }

function launchedChat(
  sessionId: string,
  { agent, recentTitle = 'Owner debugging chat' }: ChatOptions = {}
) {
  const notes = createBotTurnNotes({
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
  const launch = (resumed: boolean) =>
    context.launched(
      sessionId,
      BOT,
      directory,
      { soul: '# Bot\n', memory: '# Memory\n' },
      !resumed,
      {
        block: '',
        name: 'Bot',
        delivered: !resumed,
        rebuilt: false,
        recorded: null
      },
      resumed
    )
  launch(false)
  return { context, launch }
}

async function turnText(
  sessionId: string,
  typedBy?: AgentJournalMessageItem['typedBy'],
  options?: ChatOptions
): Promise<string> {
  const { context } = launchedChat(sessionId, options)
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

it('never says nothing is live when an item changes status between the reads', async () => {
  const actor = { kind: 'bot' as const, botId: BOT, chatId: OWNER_CHAT }
  const [item] = items.list({
    botId: BOT,
    statuses: ['working'],
    chatIds: [OWNER_CHAT],
    limit: 1
  }).items
  items.add(
    {
      ownerBotId: BOT,
      chatId: OWNER_CHAT,
      source: { kind: 'home', title: null },
      actsForAccounts: null,
      title: 'Tidy the help texts',
      status: 'planned',
      links: []
    },
    actor
  )
  const list = items.list.bind(items)
  vi.spyOn(items, 'list').mockImplementationOnce((query) => {
    const needsYou = list(query)
    items.set(item.uid, { status: 'needs_you', comment: 'Which invite?' }, actor)
    return needsYou
  })
  expect(await turnText(OWNER_CHAT)).not.toContain('no live work now')
  expect(await turnText(OWNER_CHAT)).toContain('needs you: "Owner invite delay"')

  items.set(item.uid, { status: 'done' }, actor)
  expect(await turnText(OWNER_CHAT)).toContain('no live work now. Open items: 1 planned')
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

it('sends the Needs you list once per context, and again only for a question the chat did not ask or may have lost', async () => {
  const OTHER_CHAT = '44444444-4444-4444-8444-444444444444'
  const chatActor = (chatId: string) => ({ kind: 'bot' as const, botId: BOT, chatId })
  const owner = { kind: 'owner' as const }
  const ask = (uid: string, comment: string, from = OWNER_CHAT) =>
    items.set(uid, { status: 'needs_you', comment }, chatActor(from))
  const add = (title: string, chatId = OWNER_CHAT) => {
    const { uid } = items.add(
      {
        ownerBotId: BOT,
        chatId,
        source: { kind: 'home', title: null },
        actsForAccounts: null,
        title,
        status: 'working',
        links: []
      },
      chatActor(chatId)
    )
    ask(uid, `${title}?`, chatId)
    return items.get(uid)!
  }
  const hi: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'hi' }]
  }
  const chatOn = (agent: BotAgent) => {
    const chat = launchedChat(OWNER_CHAT, { agent })
    let sends = 0
    const next: { held: string | null } = { held: 'rules' }
    const plan = async (id: string) => {
      const planned = await chat.context.plan(OWNER_CHAT, hi, next.held, id)
      next.held = 'rules'
      const text = planned?.text ?? ''
      const start = text.indexOf('[Orca: your items in Needs you')
      return { planned, note: start === -1 ? '' : text.slice(start) }
    }
    const say = async (id = `send-${++sends}`) => {
      const { planned, note } = await plan(id)
      planned?.given({ instructionsRecorded: true })
      return note
    }
    return { ...chat, next, plan, say }
  }
  const [port, region] = [add('Which port'), add('Which region')]
  const claude = chatOn('claude')
  const whole = await claude.say()
  for (const part of ['Which port', 'Which region', 'bot item set <n>', 'after this list']) {
    expect(whole).toContain(part)
  }

  // Its own asks and their ends are in the chat already.
  items.set(port.uid, { status: 'working' }, chatActor(OWNER_CHAT))
  const colour = add('Which colour')
  ask(region.uid, 'Oregon or Frankfurt?')
  expect(await claude.say()).toBe('')

  const foreign: Record<string, () => unknown> = {
    'asked by another chat': () => ask(region.uid, 'Which zone?', OTHER_CHAT),
    'edited by another chat after the ask': () =>
      items.set(colour.uid, { description: 'For the flyer' }, chatActor(OTHER_CHAT)),
    'moved here': () =>
      items.reassign(
        add('Which font', OTHER_CHAT).uid,
        { kind: 'bot', botId: BOT, name: 'Bot', chatId: OWNER_CHAT },
        chatActor(OWNER_CHAT)
      ),
    'set by the owner': () => items.ownerStatus({ uids: [port.uid], to: 'needs_you' }, owner),
    'brought back by the owner': async () => {
      const seen = [{ uid: colour.uid, othersLastEventId: colour.lastEventId }]
      items.ownerSnooze({ items: seen, until: Date.now() + 60_000 }, owner)
      await claude.say()
      items.ownerSnooze({ items: seen, until: null }, owner)
    },
    'back when its snooze ran out': async () => {
      const seen = [{ uid: colour.uid, othersLastEventId: colour.lastEventId }]
      items.ownerSnooze({ items: seen, until: Date.now() + 60_000 }, owner)
      await claude.say()
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    }
  }
  for (const [what, happens] of Object.entries(foreign)) {
    await happens()
    expect(await claude.say(), what).toContain('Which colour')
    expect(await claude.say(), what).toBe('')
  }
  vi.restoreAllMocks()

  const lost: Record<string, () => unknown> = {
    compaction: () => claude.context.compacted!(OWNER_CHAT, undefined),
    'rewind in place': () => {
      claude.next.held = null
    },
    'agent restart': () => claude.launch(true),
    'new conversation': () => claude.launch(false),
    disconnect: () => claude.context.providerDisconnected!(OWNER_CHAT),
    'compaction while a send is under way': async () => {
      claude.launch(true)
      const { planned } = await claude.plan('racing')
      claude.context.compacted!(OWNER_CHAT, undefined)
      planned?.given({ instructionsRecorded: true })
    },
    'unconfirmed send': async () => {
      ask(region.uid, 'Which area?', OTHER_CHAT)
      const { planned } = await claude.plan('unconfirmed')
      planned?.uncertain?.()
    },
    'withdrawn send': async () => {
      claude.launch(true)
      await claude.say('withdrawn')
      claude.context.unrun!(OWNER_CHAT, 'withdrawn')
    }
  }
  for (const [what, happens] of Object.entries(lost)) {
    await happens()
    expect(await claude.say(), what).toContain('Which region')
    expect(await claude.say(), what).toBe('')
  }

  // Its compactions go unreported, so every change sends the list.
  const antigravity = chatOn('antigravity')
  await antigravity.say()
  ask(colour.uid, 'Red or blue?')
  expect(await antigravity.say()).toContain('Which region')
  expect(await antigravity.say()).toBe('')
})
