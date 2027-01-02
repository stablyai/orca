import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotAgent } from '#shared/bot-types'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import { readUnsettledDispatchChains } from '../../runtime/orchestration/db/dispatch-context/unsettled-dispatch-chains-read'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { readBotActiveWork } from '../work/bot-active-work-read'
import type { BotItemRecord } from '../items/bot-items-schema'
import { botIdleItemsNote } from '../items/bot-idle-items-note'
import { BotItemsStore } from '../items/bot-items-store'
import { readStoppedItem } from '../items/bot-stopped-item'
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
  db = new OrchestrationDb(':memory:')
  // The reader thread can't open an in-memory database: its real query runs here.
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (connection) =>
    readUnsettledDispatchChains(connection, 100)
  )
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
  vi.restoreAllMocks()
  items.dispose()
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

// The runtime members the live-work read uses: the real item store, and no workers but `liveWorker`.
const runtime = (liveWorker?: string, automations: { id: string; enabled: boolean }[] = []) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBotActiveWork reads only these members
  ({
    parts: {
      orchestration: { getOrchestrationDb: () => db },
      commands: { automations: { list: () => automations } },
      bots: {
        botItems: {
          store: () => ({
            list: async (query: Parameters<BotItemsStore['list']>[0]) => items.list(query),
            chatsWithWork: async (...args: Parameters<BotItemsStore['chatsWithWork']>) =>
              items.chatsWithWork(...args),
            stopped: async (query: Parameters<BotItemsStore['stopped']>[0]) => items.stopped(query)
          }),
          views: async (records: BotItemRecord[]) =>
            records.map((record) => ({
              ...record,
              links: items.links(record.uid).flatMap(({ kind, ref }) => {
                const active = automations.some(({ id, enabled }) => enabled && id === ref)
                return active || ref === liveWorker ? [{ kind, ref, state: 'working', active }] : []
              }),
              wait: null,
              chat: { id: record.chatId }
            }))
        },
        botWork: { listActive: async () => [] },
        records: { list: () => [] }
      }
    }
  }) as never

// Each fixture chat is its own session.
const stoppedItemOf = (turn: Parameters<typeof readStoppedItem>[1]) =>
  readStoppedItem(runtime(), turn, () => (chatId) => chatId)

async function turnText(
  sessionId: string,
  typedBy?: AgentJournalMessageItem['typedBy'],
  { agent, recentTitle = 'Owner debugging chat' }: { agent?: BotAgent; recentTitle?: string } = {}
): Promise<string> {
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
    stoppedItem: (turn) => stoppedItemOf(turn)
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

it('says each stop once, the oldest first, through comments, a restart and a turn taken back', async () => {
  const actor = { kind: 'bot' as const, botId: BOT, chatId: OWNER_CHAT }
  const [item] = items.list({
    botId: BOT,
    statuses: ['working'],
    chatIds: [OWNER_CHAT],
    limit: 1
  }).items
  // As after a restart: only what the chat's record saved is known.
  const read = stoppedItemOf({
    botId: BOT,
    sessionId: OWNER_CHAT,
    access: { kind: 'people', accounts: null },
    agent: undefined,
    from: undefined
  })
  const noteAfter = (saved: string | undefined) =>
    botIdleItemsNote(new Map(), OWNER_CHAT, saved, read)
  // What the chat's record holds from the build before reads as nothing said.
  const first = await noteAfter('[[7,"e10"]]')
  expect(first?.text).toBe(
    '[Orca: Item 1 "Owner invite delay" is In progress with no live worker or wake-up linked.]'
  )
  items.comment(item.uid, 'Still on it', actor)
  items.set(item.uid, { status: 'waiting', note: 'the deploy' }, actor)
  expect(await noteAfter(first?.idleKey)).toBeNull()
  items.set(item.uid, { status: 'working' }, actor)
  items.link(item.uid, [{ kind: 'url', ref: 'https://example.com' }], actor)
  expect(await noteAfter(first?.idleKey)).toBeNull()

  items.link(item.uid, [{ kind: 'dispatch', ref: 'ctx_ended' }], actor)
  const second = await noteAfter(first?.idleKey)
  expect(second?.text).toContain('Item 1')
  expect(await noteAfter(second?.idleKey)).toBeNull()

  for (const title of ['Part 1', 'Part 2', 'Part 3']) {
    items.add(
      {
        ownerBotId: BOT,
        chatId: OWNER_CHAT,
        source: { kind: 'home', title: null },
        actsForAccounts: null,
        title,
        status: 'working',
        links: []
      },
      actor
    )
  }
  const part1 = await noteAfter(second?.idleKey)
  expect(part1?.text).toContain('Part 1')
  expect((await noteAfter(part1?.unsay?.()))?.text).toContain('Part 1')
  const [part2] = items.list({ botId: BOT, statuses: ['working'], limit: 2 }).items.slice(-1)
  items.set(part2.uid, { status: 'planned' }, actor)
  const part3 = await noteAfter(part1?.idleKey)
  expect(part3?.text).toContain('Part 3')
  expect(await noteAfter(part3?.idleKey)).toBeNull()
})

it.each(['worker', 'automation'])(
  'names a newer stopped item behind 120 with a live %s, and the oldest once that is idle',
  async (behind) => {
    const actor = { kind: 'bot' as const, botId: BOT, chatId: OWNER_CHAT }
    const source = { kind: 'home' as const, title: null }
    const item = { ownerBotId: BOT, chatId: OWNER_CHAT, source, status: 'working' as const }
    const start = () =>
      db.dispatches.createDispatchContext({
        taskId: db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Work' }).id,
        assigneeHandle: 'worker',
        creator: { kind: 'system' },
        maxDepth: 1
      }).id
    // Its item links the first step; the follow-up is the one still running.
    const worker = start()
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(worker)
    db.db
      .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
      .run(worker, start())
    const [first] = items.list({
      botId: BOT,
      statuses: ['working'],
      chatIds: [OWNER_CHAT],
      limit: 1
    }).items
    items.set(first.uid, { status: 'done' }, actor)
    const link =
      behind === 'worker'
        ? { kind: 'dispatch' as const, ref: worker }
        : { kind: 'automation' as const, ref: 'daily' }
    for (let n = 0; n < 120; n++) {
      items.add({ ...item, title: `Live ${n}`, links: [link] }, actor)
    }
    items.add(
      { ...item, title: 'Stopped', links: [{ kind: 'automation', ref: 'switched-off' }] },
      actor
    )
    const turn = {
      botId: BOT,
      sessionId: OWNER_CHAT,
      access: { kind: 'people' as const, accounts: null },
      agent: undefined,
      from: undefined
    }
    const automations = [
      { id: 'daily', enabled: true },
      { id: 'switched-off', enabled: false }
    ]
    const route = () => (chatId: string) => chatId
    const read = readStoppedItem(runtime(worker, automations), turn, route)
    expect((await read([])).next?.title).toBe('"Stopped"')
    for (let n = 0; n < 48; n++) {
      items.add({ ...item, title: `Free ${n}`, links: [] }, actor)
    }
    // The worker's Dispatch is still open, but it has gone quiet.
    const idle = readStoppedItem(runtime(), turn, route)
    expect((await idle([])).next?.title).toBe('"Live 0"')
  }
)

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

it('excludes owner and other client context from external A2A prompts', async () => {
  const external = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444']
  for (const [index, sessionId] of external.entries()) {
    db.botConversationActsFor.recordBotConversationActsFor(sessionId, {
      actsFor: [{ kind: 'external', source: 'a2a', clientId: `client-${index}` }]
    })
    items.add(
      {
        ownerBotId: BOT,
        chatId: sessionId,
        source: { kind: 'home', title: null },
        actsForAccounts: null,
        title: `Client ${index} secret`,
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: BOT, chatId: sessionId }
    )
  }
  for (const sessionId of external) {
    const prompt = await turnText(sessionId)
    expect(prompt).toContain('isolated external A2A client')
    expect(prompt).toContain('not your owner')
    for (const secret of [
      'Owner invite delay',
      'Owner debugging chat',
      'Teammate report draft',
      'Client 0 secret',
      'Client 1 secret'
    ]) {
      expect(prompt).not.toContain(secret)
    }
  }
  expect(await turnText(OWNER_CHAT)).toContain('Owner invite delay')
})
