import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotChatTreeRead } from '../../../shared/bots/chat-tree/bot-chat-tree'
import {
  buildBotChatTree,
  HOME_CHAT_TITLE,
  NO_HOME_CHAT_ID,
  placeBotChatDispatches,
  type BotChatHostFacts,
  type BotChatTreeDispatch
} from '../../../shared/bots/chat-tree/bot-chat-tree-model'
import type { BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import { botChatTreeForViewer } from './bot-chat-tree-viewer'
import { runtimeBotChatSearchHost, searchBotChats } from '../chats/bot-chat-search-host'
import { B, O, rig, settleTeammateRig, TEAMMATE } from '../team-share/teammate-tabs.test-support'
import { sessionCreator, stampedDispatch } from '../team-share/home-worker-start.test-support'
import { readSharedBotChatTreeParts } from './bot-chat-tree-host'
import { makeTestBot } from '../core/bot.test-fixture'

afterEach(settleTeammateRig)

const ALICE = 'acct-alice'
const ALICE_TOO = 'acct-alice-2'

const aliceShare = (accountId: string) => ({
  kind: 'account' as const,
  shareId: `share-${accountId}`,
  accountId,
  name: 'Alice',
  email: 'alice@example.com',
  addedAt: 1
})
const bot = { shares: [aliceShare(ALICE), aliceShare(ALICE_TOO)] }
const owner = { bot, person: 'owner' as const }
const viewerAlice = { bot, person: { accountId: ALICE }, ownerName: 'Jin' }

function chat(chatId: string, fields: Partial<BotChatHostFacts> = {}): BotChatHostFacts {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 1,
    unread: false,
    closed: false,
    ...fields
  }
}
function dispatch(id: string, chatId: string, worktreeId: string): BotChatTreeDispatch {
  return { id, chatId, settled: false, failed: false, at: 5, worktreeId }
}
const homeOfChat = (chatId: string): BotHomeOf =>
  chatId.startsWith('alice-') ? { accountId: ALICE } : 'owner'

/** The host tree, then each viewer's projection, from one set of chats and Dispatches. */
function trees(aliceHomeMade: boolean, page = false) {
  const chats = [
    chat('owner-home', { origin: 'home', title: HOME_CHAT_TITLE, whoseHome: 'owner' }),
    ...(aliceHomeMade
      ? [chat('alice-home', { title: 'Alice’s Home', whoseHome: { accountId: ALICE } })]
      : []),
    chat('alice2-home', { title: 'Alice’s Home', whoseHome: { accountId: ALICE_TOO } }),
    chat('alice-side', { closed: true }),
    chat('owner-side')
  ]
  const placed = placeBotChatDispatches(
    chats,
    [dispatch('d-alice', 'alice-side', 'wt-alice'), dispatch('d-owner', 'owner-side', 'wt-owner')],
    homeOfChat
  )
  const host = buildBotChatTree({
    chats,
    placed,
    workers: new Map(),
    // Owner-only work: a handed-over agent and a workspace handed to the agent.
    extras: [
      {
        worker: {
          key: 'handed',
          title: 'handed',
          state: 'running',
          startedAt: 1,
          worktreeId: 'wt-handed'
        },
        settled: false,
        at: 1
      }
    ],
    homeWorkspaceIds: ['wt-moved-in'],
    ...(page ? { page: { chatId: 'owner-side' } } : {})
  })
  return {
    host,
    alice: botChatTreeForViewer(host, viewerAlice, { page }),
    owner: botChatTreeForViewer(host, owner, { page })
  }
}

const homes = (tree: BotChatTreeRead) => tree.chats.filter((entry) => entry.origin === 'home')
const workerKeys = (tree: BotChatTreeRead, chatId: string) =>
  tree.chats.find((entry) => entry.chatId === chatId)?.running.map((worker) => worker.key) ?? []

describe.each([true, false])('chats tree per viewer (Alice’s Home made: %s)', (made) => {
  it('never puts the owner’s work in a teammate’s Home', () => {
    const { host } = trees(made)
    expect(workerKeys(host, 'owner-home')).toEqual(['handed'])
    expect(host.workspaceChats['wt-handed']).toBe('owner-home')
    expect(host.workspaceChats['wt-moved-in']).toBe('owner-home')
  })

  it('never gives a teammate the owner’s read marks or tabs', () => {
    const { alice } = trees(made)
    expect(alice.chats.every((entry) => !entry.unread && entry.tab === undefined)).toBe(true)
    expect(alice.chats.some((entry) => entry.unseen)).toBe(false)
  })

  it('never shows Alice’s worker under the owner’s Home', () => {
    const { owner } = trees(made)
    expect(workerKeys(owner, 'owner-home')).toEqual(['handed'])
    expect(workerKeys(owner, NO_HOME_CHAT_ID)).toEqual([])
    const aliceRow = owner.chats.find((entry) =>
      entry.running.some((w) => w.key === 'worker:d-alice')
    )
    expect(aliceRow).toMatchObject({ homeOf: 'Alice', title: 'Alice’s Home', origin: 'side' })
  })
})

describe('two teammates both named Alice', () => {
  it('match by account, so each has only their own Home as Home', () => {
    const { alice, owner } = trees(true)
    expect(homes(alice).map((entry) => entry.chatId)).toEqual(['alice-home'])
    expect(alice.chats.find((entry) => entry.chatId === 'alice2-home')).toMatchObject({
      origin: 'side',
      homeOf: 'Alice'
    })
    expect(
      owner.chats
        .filter((entry) => entry.homeOf === 'Alice')
        .map((e) => e.chatId)
        .sort()
    ).toEqual(['alice-home', 'alice2-home'])
  })
})

it('keeps the start time of a finished server-owned worker, which has no record here', () => {
  const finished: BotChatTreeDispatch = {
    ...dispatch('d-server', 'side', 'wt-server'),
    settled: true,
    startedAt: 1_000_000,
    at: 1_600_000,
    serverEnvironmentId: 'env-server'
  }
  const tree = buildBotChatTree({
    chats: [chat('side')],
    placed: [{ dispatch: finished, chatId: 'side' }],
    workers: new Map()
  })
  const row = tree.chats.find((entry) => entry.chatId === 'side')?.finished[0]
  expect(row).toMatchObject({ startedAt: 1_000_000, settledAt: 1_600_000 })
})

it('keeps owner read marks and tabs out of a teammate search on the same cached tree', async () => {
  const tree = buildBotChatTree({
    chats: [chat('release', { unread: true, tab: true })],
    placed: [],
    workers: new Map()
  })
  const parts = { tree, placed: [], workerChats: [], rootOf: (id: string) => id }
  const host = {
    bots: () => [makeTestBot({ id: 'bot-1' })],
    treeParts: async () => parts,
    contentMatches: async () => [],
    dispatchWorkers: async () => []
  }
  const params = { botId: 'bot-1', query: 'release' }
  const mine = await searchBotChats(host, params)
  const shared = await searchBotChats(host, params, { person: 'owner', teammateReads: true })
  expect(mine.chats[0]).toMatchObject({ unread: true, tab: true })
  expect(shared.chats[0]?.unread).toBe(false)
  expect(shared.chats[0]?.tab).toBeUndefined()
})

it('lists to a team’s Member, and finds, only their own workers, whoever’s chat those stand under', async () => {
  const r = await rig()
  const { accountId, botId } = TEAMMATE
  const [owners, mates] = [await r.create('owner-desk'), await r.create('mate-desk')]
  const worker = (chat: string, starter: string) =>
    stampedDispatch(r, { ...sessionCreator(chat), starter }).id
  const own = [worker(mates, `account:${accountId}`), worker(owners, `account:${accountId}`)]
  // The owner also handed the bot a workspace on a paired computer, where an agent works.
  await r.runtime.parts.bots.records.update(botId, () => ({
    handedPairedWorkspaces: [{ environmentId: 'env-1', worktreeId: 'wt-paired' }]
  }))
  const paired = {
    worktreeId: 'wt-paired',
    crossStoreParent: { parent: { workspaceKey: r.home } },
    agents: [
      {
        paneKey: 'pane-paired',
        state: 'working',
        stateStartedAt: 1,
        prompt: '',
        taskTitle: 'work-paired'
      }
    ]
  }
  vi.spyOn(r.runtime.parts.orchestration, 'callOrchestrationWorkerServer').mockResolvedValue({
    worktrees: [paired]
  })
  const others = [worker(mates, 'owner'), worker(owners, 'owner'), 'wt-paired']
  const seen = async (member?: { accountId: string }) => {
    const tree = await readSharedBotChatTreeParts(r.runtime, { botId }, member)
    const host = runtimeBotChatSearchHost(r.runtime, member)
    const found = await searchBotChats(host, { botId, query: 'work-' })
    const texts = [tree.tree, found].map((read) => JSON.stringify(read))
    const has = (id: string) => texts.map((text) => text.includes(id))
    return { own: own.map(has), others: [...others, owners].map(has) }
  }
  const [yes, no] = [
    [true, true],
    [false, false]
  ]
  expect(await seen()).toEqual({ own: [yes, yes], others: [yes, yes, yes, yes] })
  expect(await seen({ accountId })).toEqual({ own: [yes, yes], others: [no, no, no, no] })
})

it('projects only a team Member’s own itemNeedsYou and snooze wake deadlines in readSharedBotChatTreeParts', async () => {
  const r = await rig()
  const { accountId, botId } = TEAMMATE
  const [owners, mates] = [O, B]
  const items = await r.runtime.parts.bots.botItems.store()
  const now = 1_800_000_000_000
  vi.useFakeTimers({ now, toFake: ['Date'] })
  try {
    const ownerActor = { kind: 'bot', botId, chatId: owners } as const
    const mateActor = { kind: 'bot', botId, chatId: mates } as const

    // Owner has a snoozed needs_you item on owner's chat (waking in 30s) and an unsnoozed one.
    const ownerSnoozed = await items.add(
      {
        ownerBotId: botId,
        chatId: owners,
        source: { kind: 'chat', title: 'Owner chat' },
        title: 'Owner snoozed ask',
        status: 'working',
        actsForAccounts: null,
        links: []
      },
      ownerActor,
      now
    )
    const ownerAsked = await items.set(
      ownerSnoozed.uid,
      { status: 'needs_you', comment: 'Owner snooze?' },
      ownerActor,
      now
    )
    const ownerWakeAt = now + 30_000
    await items.ownerSnooze(
      {
        items: [{ uid: ownerSnoozed.uid, othersLastEventId: ownerAsked.eventId! }],
        until: ownerWakeAt
      },
      { kind: 'owner' },
      now
    )

    // Mate has an unsnoozed needs_you item on mate's chat and a later snoozed item (waking in 90s).
    const mateOpen = await items.add(
      {
        ownerBotId: botId,
        chatId: mates,
        source: { kind: 'chat', title: 'Mate chat' },
        title: 'Mate open ask',
        status: 'working',
        actsForAccounts: [accountId],
        links: []
      },
      mateActor,
      now
    )
    await items.set(
      mateOpen.uid,
      { status: 'needs_you', comment: 'Mate decision?' },
      mateActor,
      now
    )

    const mateSnoozed = await items.add(
      {
        ownerBotId: botId,
        chatId: mates,
        source: { kind: 'chat', title: 'Mate chat' },
        title: 'Mate snoozed ask',
        status: 'working',
        actsForAccounts: [accountId],
        links: []
      },
      mateActor,
      now
    )
    const mateSnoozedAsked = await items.set(
      mateSnoozed.uid,
      { status: 'needs_you', comment: 'Mate later?' },
      mateActor,
      now
    )
    const mateWakeAt = now + 90_000
    await items.ownerSnooze(
      {
        items: [{ uid: mateSnoozed.uid, othersLastEventId: mateSnoozedAsked.eventId! }],
        until: mateWakeAt
      },
      { kind: 'owner' },
      now
    )

    const ownerParts = await readSharedBotChatTreeParts(r.runtime, { botId })
    expect(ownerParts.tree.itemNeedsYouWakeAt).toBe(ownerWakeAt)

    const memberParts = await readSharedBotChatTreeParts(r.runtime, { botId }, { accountId })
    expect(memberParts.tree.chats.some((entry) => entry.chatId === owners)).toBe(false)
    expect(memberParts.tree.chats.find((entry) => entry.chatId === mates)?.itemNeedsYou).toBe(true)
    expect(memberParts.tree.itemNeedsYouWakeAt).toBe(mateWakeAt)
    expect(memberParts.tree.itemNeedsYouWakeInMs).toBe(90_000)
  } finally {
    vi.useRealTimers()
  }
})
