import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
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
import { botWaitingItemKeys } from './bot-idle-items-note'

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
        list: async (query: Parameters<BotItemsStore['list']>[0]) => items.list(query),
        prWatchedItemUids: async () => []
      }),
      views: async (records: BotItemRecord[]) =>
        records.map((record) => ({
          ...record,
          links: [],
          wait: null,
          chat: { id: record.chatId }
        }))
    },
    botWork: { listActive: async () => [] }
  }) as never

async function turnText(
  sessionId: string,
  typedBy?: AgentJournalMessageItem['typedBy']
): Promise<string> {
  const notes = createBotTurnNotes({
    audience: createBotTurnAudience({
      getOrchestrationDb: () => db,
      listAutomationRuns: () => [],
      showAutomation: () => {
        throw new Error('none')
      },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    }),
    recentChats: async () =>
      botRecentChatsSection(
        'Bot',
        [
          {
            id: OWNER_CHAT,
            title: 'Owner debugging chat',
            lastActivityAt: NOW - 60_000,
            lastSaid: 'Owner reply',
            workers: [],
            self: false
          }
        ],
        NOW
      ),
    activeWork: (botId, scope) => readBotActiveWork(runtime(), botId, scope),
    endedTurns: async () => 0,
    bot: () => ({ shares: [KIM_SHARE] }),
    // Each fixture chat is its own session.
    routeIdleItems: () => (chatId) => chatId,
    waitingNow: (botId, uids) =>
      botWaitingItemKeys(items, botId, uids, async (records) =>
        records.map(({ uid }) => ({ uid, links: [] }))
      )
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
  context.launched(sessionId, BOT, directory, { soul: '# Bot\n', memory: '# Memory\n' }, true, {
    block: '',
    name: 'Bot',
    delivered: true,
    rebuilt: false,
    recorded: null
  })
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

// The live-work read is cached a few seconds: a Waiting item closed before the check is not named,
// while an In progress one nothing runs for still is, and a failed check leaves out only the Waiting
// one. A look-around opening checks each Waiting item it names, whichever chat owns it.
it('names a Waiting item only while it still waits when the note is built', async () => {
  const chat = { id: OWNER_CHAT, kind: 'home' as const, title: null }
  const section = {
    text: '',
    key: 'k',
    idle: [
      { number: 7, key: 'e1', chatId: OWNER_CHAT, waiting: { uid: 'uid-7' } },
      { number: 8, key: 'e1', chatId: OWNER_CHAT },
      { number: 9, key: 'e1', chatId: 'another-chat', waiting: { uid: 'uid-9' } }
    ],
    idleLookItems: [
      { number: 7, title: 'Waits', chat, status: 'waiting' as const },
      { number: 8, title: 'Works', chat, status: 'working' as const },
      { number: 9, title: 'Elsewhere', chat, status: 'waiting' as const }
    ]
  }
  const note = async (
    waitingNow: (botId: string, uids: readonly string[]) => Promise<ReadonlyMap<string, string>>,
    routed: boolean | 'throws' = true
  ) => {
    const notes = createBotTurnNotes({
      audience: createBotTurnAudience({
        getOrchestrationDb: () => db,
        listAutomationRuns: () => [],
        showAutomation: () => {
          throw new Error('none')
        },
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
      }),
      recentChats: async () => null,
      activeWork: async () => section,
      endedTurns: async () => 0,
      bot: () => ({ shares: [] }),
      routeIdleItems: () =>
        routed === 'throws'
          ? () => {
              throw new Error('records unreadable')
            }
          : routed
            ? (chatId) => chatId
            : undefined,
      waitingNow,
      isLookOpening: () => true
    })
    return (await notes.turnNote(OWNER_CHAT, BOT, undefined, 'look-1'))?.text ?? ''
  }
  const asked: string[][] = []
  const closed = await note(async (_botId, uids) => {
    asked.push([...uids])
    return new Map([['uid-9', 'e1']])
  })
  expect(asked).toEqual([['uid-7', 'uid-9']])
  for (const text of [closed, await note(() => Promise.reject(new Error('busy')))]) {
    expect(text).toContain('Item 8 is In progress but nothing is running for it')
    expect(text).toContain('Item 8 "Works" is In progress')
    expect(text).not.toMatch(/Item 7 /)
  }
  expect(closed).toContain('Item 9 "Elsewhere" has been Waiting')
  const stillWaits = await note(async () => new Map([['uid-7', 'e1']]))
  expect(stillWaits).toContain('Item 7 has been Waiting over a day')
  expect(stillWaits).toContain('Item 7 "Waits" has been Waiting')
  // While the chat records can't say, there is no note, but the look still gets its facts.
  const unrouted = await note(async () => new Map([['uid-7', 'e1']]), false)
  expect(unrouted).not.toContain('nothing is running for it')
  expect(unrouted).toContain('Item 8 "Works" is In progress')
  expect(unrouted).toContain('Item 7 "Waits" has been Waiting')
  // A chat whose records can't be read: its items are no one's this turn, and the turn goes on.
  const unreadable = await note(async () => new Map([['uid-7', 'e1']]), 'throws')
  expect(unreadable).not.toContain('nothing is running for it')
  expect(unreadable).toContain('Item 8 "Works" is In progress')
})

// The check reflects the item when it runs. The turn's other reads (here its recent chats) may still
// be running then; a change in that window is not seen, and the note names the item once.
it('checks a Waiting item when the note is built, while the turn may still read on', async () => {
  const section = {
    text: '',
    key: 'k',
    idle: [{ number: 7, key: 'e1', chatId: OWNER_CHAT, waiting: { uid: 'uid-7' } }]
  }
  const plan = async (closedBeforeCheck: boolean) => {
    let waiting = !closedBeforeCheck
    let checked = (): void => {}
    const check = new Promise<void>((resolve) => {
      checked = resolve
    })
    let release = (): void => {}
    const sibling = new Promise<void>((resolve) => {
      release = resolve
    })
    const notes = createBotTurnNotes({
      audience: () => ({ kind: 'owner' }),
      recentChats: async () => {
        await sibling
        return null
      },
      activeWork: async () => section,
      endedTurns: async () => 0,
      bot: () => ({ shares: [] }),
      routeIdleItems: () => (chatId) => chatId,
      waitingNow: async () => {
        checked()
        return new Map(waiting ? [['uid-7', 'e1']] : [])
      }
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
    context.launched(OWNER_CHAT, BOT, directory, { soul: '# Bot\n', memory: '# Memory\n' }, true, {
      block: '',
      name: 'Bot',
      delivered: true,
      rebuilt: false,
      recorded: null
    })
    const planned = context.plan(
      OWNER_CHAT,
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] },
      undefined
    )
    await check
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Closed after the check, while the recent chats are still read.
    waiting = false
    release()
    return (await planned)?.text ?? ''
  }
  expect(await plan(true)).not.toContain('Item 7 has been Waiting')
  expect(await plan(false)).toContain('Item 7 has been Waiting')
})

// A wait linked earlier and turned on since adds no item event: the check reads link states too.
it('leaves out a Waiting item whose linked wait is active now', async () => {
  const store = BotItemsStore.open(':memory:')
  const actor = { kind: 'bot' as const, botId: BOT, chatId: OWNER_CHAT }
  const add = (title: string) =>
    store.add(
      {
        ownerBotId: BOT,
        chatId: OWNER_CHAT,
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links: []
      },
      actor
    ).uid
  const [idle, woken, working] = [add('Idle'), add('Woken'), add('Working')]
  store.set(idle, { status: 'waiting', note: 'CI' }, actor)
  store.set(woken, { status: 'waiting', note: 'CI' }, actor)
  const keys = await botWaitingItemKeys(store, BOT, [idle, woken, working], async (records) =>
    records.map(({ uid }) => ({
      uid,
      links:
        uid === woken ? [{ kind: 'automation' as const, ref: 'a1', name: 'CI', active: true }] : []
    }))
  )
  expect([...keys.keys()]).toEqual([idle])
  store.dispose()
})
