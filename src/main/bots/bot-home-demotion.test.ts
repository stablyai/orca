import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { orderBotChats } from '../../shared/bots/bot-chat-tree'
import { BOT_HOME_NAME, botHome, withBotHome, type BotHomeOf } from '../../shared/bots/bot-home-of'
import { botSidebarListedChats } from '../../shared/bots/bot-sidebar-chat-groups'
import type { BotAccountShare } from '../../shared/bots/bot-team-shares'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { conversationRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { listBotChats } from '../runtime/rpc/methods/bots-chats'
import { makeTestBot } from './bot.test-fixture'
import { closeReplacedBotChat } from './bot-chat-replacement'
import { botChatSessions } from './bot-chat-session'
import { readBotChatTreeParts, type BotChatTreeHost } from './bot-chat-tree-host'
import { botChatTreeForViewer } from './bot-chat-tree-viewer'

const OWNER_HOME_1 = '11111111-1111-4111-8111-111111111111'
const ALICE = { accountId: 'acct-alice' }
const ALICE_HOME = '22222222-2222-4222-8222-222222222222'
const BOT_LOCATION = {
  ...HOST_TEST_LOCATION,
  workspaceId: 'folder:home',
  workspaceKind: 'folder' as const
}

function aliceShare(homeSessionId: string): BotAccountShare {
  return {
    kind: 'account',
    shareId: 'share-alice',
    accountId: ALICE.accountId,
    name: 'Alice',
    email: 'alice@example.com',
    addedAt: 1,
    acceptedAt: 2,
    homeSessionId
  }
}

describe('demoting a previous Home Chat to a Side Chat on New Home Chat', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let dbDir = ''

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    if (dbDir) {
      rmSync(dbDir, { recursive: true, force: true })
    }
    rig = undefined
    db = undefined
    dbDir = ''
  })

  async function setup({
    initialOwnerVisible = true,
    initialOwnerTurn = { prompt: 'Ship the billing fix', reply: 'Done', at: 10_000 }
  }: {
    initialOwnerVisible?: boolean
    initialOwnerTurn?: { prompt: string; reply: string; at: number } | null
  } = {}) {
    let bot: Bot = makeTestBot({
      id: 'bot-1',
      agent: 'codex',
      chatSessionId: OWNER_HOME_1,
      folderWorkspaceId: 'home',
      shares: [aliceShare(ALICE_HOME)]
    })
    dbDir = mkdtempSync(join(tmpdir(), 'orca-home-demotion-'))
    db = new OrchestrationDb(join(dbDir, 'orchestration.db'))
    rig = await createQueuedMessageTestRig({
      sessionId: OWNER_HOME_1,
      location: BOT_LOCATION,
      teammateHomeBots: () => [bot]
    })
    const current = rig
    const wrapHost = (base: StructuredAgentSessionHost): StructuredAgentSessionHost => {
      const wrapped: StructuredAgentSessionHost = Object.create(base)
      wrapped.setUserConversationName = async (sessionId, name, write) => {
        await current.store.setUserConversationName(sessionId, name, write)
        return null
      }
      return wrapped
    }
    let activeHost = wrapHost(current.host)
    setStructuredAgentSessionHost(activeHost)

    const openTabs = new Set<string>()
    let activeTab: string | null = null
    const closeChatTabs = vi.fn(async ({ sessionId }: { sessionId: string }) => {
      openTabs.delete(sessionId)
      return { hostList: true }
    })
    const retireTabSnapshot = vi.fn((sessionId: string) => {
      openTabs.delete(sessionId)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime subset exercised by closeReplacedBotChat.
    const runtime = {
      bots: { list: () => [bot] },
      getOrchestrationDb: () => db!,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      chatTabPersonOf: () => 'owner' as const,
      chatTabPeople: () => ['owner' as const],
      closeChatTabs,
      currentLocalStructuredSessionPresentation: () => null,
      captureStructuredAgentSessionPresentation: () => ({ raw: null }),
      retireStructuredAgentSessionTabFromSnapshot: retireTabSnapshot,
      removeCapturedStructuredSessionSavedTabs: vi.fn()
    } as unknown as OrcaRuntimeService

    const attachSession = async (sessionId: string, withProviderHandle: boolean) => {
      if (withProviderHandle) {
        const attached = await activeHost.attach(
          QUEUED_RIG_CALLER,
          hostTestAttachParams(null, {
            envelope: {
              sessionId,
              clientOperationId: hostTestOperationId(),
              expectedRuntimeFence: null,
              payloadFingerprint: ''
            },
            providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` },
            location: BOT_LOCATION
          })
        )
        expect(attached).toMatchObject({ ok: true })
        return
      }
      const created = await activeHost.create(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          providerHandle: null,
          location: BOT_LOCATION
        })
      )
      expect(created).toMatchObject({ ok: true })
    }

    await attachSession(ALICE_HOME, true)
    await activeHost.setUserConversationName(OWNER_HOME_1, BOT_HOME_NAME, 'rename')
    if (initialOwnerTurn) {
      const sent = current.send(initialOwnerTurn.prompt)
      expect(await sent.result).toMatchObject({ ok: true })
      await current.settleAccepted(sent.id, { reply: initialOwnerTurn.reply })
    }
    if (initialOwnerVisible) {
      await current.store.setSessionTabVisibility(OWNER_HOME_1, true)
      openTabs.add(OWNER_HOME_1)
      activeTab = OWNER_HOME_1
    }

    const showTab = vi.fn(async (_bot: Bot, sessionId: string) => {
      await current.store.setSessionTabVisibility(sessionId, true)
      openTabs.add(sessionId)
    })
    const activateTab = vi.fn(async (_bot: Bot, sessionId: string) => {
      await current.store.setSessionTabVisibility(sessionId, true)
      openTabs.add(sessionId)
      activeTab = sessionId
    })

    const chats = botChatSessions({
      bots: {
        list: () => [bot],
        setHome: async (_id, of: BotHomeOf, sessionId: string) => {
          bot = { ...bot, ...withBotHome(bot, of, sessionId) }
          return bot
        }
      },
      host: async () => activeHost,
      createChat: async (_bot, sessionId, of) => {
        await attachSession(sessionId, false)
        if (of === 'owner') {
          await current.store.setSessionTabVisibility(sessionId, true)
          openTabs.add(sessionId)
        }
      },
      showTab,
      isTabActive: (_bot, sessionId) => activeTab === sessionId,
      activateTab,
      closeChat: (sessionId, options) =>
        closeReplacedBotChat(runtime, sessionId, undefined, options),
      dropUnreadMail: async () => {}
    })

    const readSidebar = async () => {
      const treeHost: BotChatTreeHost = {
        bots: () => [bot],
        sessionRecords: async () => conversationRecordReader(current.store),
        db: () => db!,
        backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
        externalConversations: () => [],
        chatTabs: async () =>
          [...openTabs]
            .filter((sessionId) => current.store.isSessionTabVisible(sessionId))
            .map((sessionId) => ({
              sessionId,
              title: current.store.getConversation(sessionId)?.conversationName ?? ''
            })),
        statusRows: () => [],
        automations: () => [],
        automationRuns: () => new Map(),
        recordedWorkers: async () => [],
        dispatchWorkers: async () => []
      }
      const parts = await readBotChatTreeParts(treeHost, { botId: bot.id })
      const view = botChatTreeForViewer(parts.tree, { bot, person: 'owner' }, { page: false })
      return botSidebarListedChats(orderBotChats(view.chats))
    }

    const readOpenBotChats = () =>
      listBotChats(conversationRecordReader(current.store), db!, bot, null, {
        botOfLook: () => null,
        botOfTidyUp: () => null
      }).filter((row) => !row.closed)

    const reloadFromDisk = async () => {
      await current.crashRestartHostFromDisk()
      activeHost = wrapHost(current.host)
      setStructuredAgentSessionHost(activeHost)
    }

    const readJournalPrompts = async (sessionId: string) => {
      const page = await activeHost.history({ sessionId, direction: 'tail' })
      expect(page).toMatchObject({ ok: true })
      if (!page.ok) {
        return []
      }
      return page.page.items.flatMap((item) =>
        item.body.kind === 'message' && item.body.role === 'user'
          ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
          : []
      )
    }

    return {
      chats,
      bot: () => bot,
      host: () => activeHost,
      store: () => current.store,
      activeTab: () => activeTab,
      showTab,
      activateTab,
      closeChatTabs,
      readSidebar,
      readOpenBotChats,
      readJournalPrompts,
      reloadFromDisk,
      send: (sessionId: string, text: string) =>
        current.send(text, undefined, {
          sessionId,
          fence: current.store.getConversation(sessionId)?.currentFence
        }),
      settle: (operationId: string, opts?: { reply?: string }) =>
        current.settleAccepted(operationId, opts)
    }
  }

  it('demotes non-empty Home Chats into visible Side Chats with history and titles intact across resets and reload', async () => {
    const env = await setup()

    const home2 = await env.chats.reset('bot-1', 'owner')
    expect(env.bot().chatSessionId).toBe(home2)
    expect(env.activeTab()).toBe(home2)
    expect(env.closeChatTabs).not.toHaveBeenCalled()
    expect(env.store().isSessionTabVisible(OWNER_HOME_1)).toBe(true)
    expect(await env.readJournalPrompts(OWNER_HOME_1)).toEqual(['Ship the billing fix'])
    // Synthetic "Home" name is released from the demoted chat and moved to the new Home Chat.
    expect(env.store().getConversation(home2)?.conversationName).toBe(BOT_HOME_NAME)
    expect(env.store().getConversation(OWNER_HOME_1)?.conversationName).toBeUndefined()

    const afterFirst = await env.readSidebar()
    expect(
      afterFirst.map((chat) => ({ id: chat.chatId, origin: chat.origin, closed: chat.closed }))
    ).toEqual([
      { id: home2, origin: 'home', closed: false },
      { id: OWNER_HOME_1, origin: 'side', closed: false }
    ])
    expect(afterFirst[1].title).toBe('Codex Chat')
    expect(env.readOpenBotChats().map((row) => ({ id: row.id, home: row.home }))).toEqual(
      expect.arrayContaining([
        { id: home2, home: true },
        { id: OWNER_HOME_1, home: false }
      ])
    )

    // Give the second Home Chat a real turn and a custom title, then start a third Home Chat.
    const sent2 = env.send(home2, 'Plan Q4 rollout')
    expect(await sent2.result).toMatchObject({ ok: true })
    await env.settle(sent2.id, { reply: 'Drafted' })
    await env.store().updateRecord(home2, {
      kind: 'last-turn',
      lastTurn: { prompt: 'Plan Q4 rollout', reply: 'Drafted', at: 20_000, state: 'settled' }
    })
    await env.host().setUserConversationName(home2, 'Q4 Launch Plan', 'rename')

    const home3 = await env.chats.reset('bot-1', 'owner')
    expect(env.bot().chatSessionId).toBe(home3)
    expect(env.store().getConversation(home2)?.conversationName).toBe('Q4 Launch Plan')

    const afterSecond = await env.readSidebar()
    expect(
      afterSecond.map((chat) => ({
        id: chat.chatId,
        origin: chat.origin,
        title: chat.title,
        closed: chat.closed
      }))
    ).toEqual([
      { id: home3, origin: 'home', title: 'Home Chat', closed: false },
      { id: home2, origin: 'side', title: 'Q4 Launch Plan', closed: false },
      { id: OWNER_HOME_1, origin: 'side', title: 'Codex Chat', closed: false }
    ])

    // Reload persisted record store and tab visibility from disk: all demoted Side Chats and history persist.
    await env.reloadFromDisk()
    expect(await env.readJournalPrompts(OWNER_HOME_1)).toEqual(['Ship the billing fix'])
    expect(await env.readJournalPrompts(home2)).toEqual(['Plan Q4 rollout'])
    const afterReload = await env.readSidebar()
    expect(
      afterReload.map((chat) => ({
        id: chat.chatId,
        origin: chat.origin,
        title: chat.title,
        closed: chat.closed
      }))
    ).toEqual([
      { id: home3, origin: 'home', title: 'Home Chat', closed: false },
      { id: home2, origin: 'side', title: 'Q4 Launch Plan', closed: false },
      { id: OWNER_HOME_1, origin: 'side', title: 'Codex Chat', closed: false }
    ])
    expect(
      env
        .readOpenBotChats()
        .filter((row) => row.home)
        .map((row) => row.id)
    ).toEqual([home3])
    expect(
      env
        .readOpenBotChats()
        .filter((row) => !row.home)
        .map((row) => row.id)
    ).toEqual([home2, OWNER_HOME_1])
  })

  it('retires an empty Home Chat instead of adding a blank row to Side Chats', async () => {
    const env = await setup()
    // First reset demotes non-empty OWNER_HOME_1 and creates an empty home2.
    const home2 = await env.chats.reset('bot-1', 'owner')
    expect(env.store().isSessionTabVisible(home2)).toBe(true)

    // Second reset while home2 is still untouched retires home2 instead of demoting it.
    const home3 = await env.chats.reset('bot-1', 'owner')
    expect(env.bot().chatSessionId).toBe(home3)
    expect(env.store().isSessionTabVisible(home2)).toBe(false)
    expect(env.closeChatTabs).toHaveBeenCalledWith(expect.objectContaining({ sessionId: home2 }))

    const listed = await env.readSidebar()
    expect(listed.map((chat) => ({ id: chat.chatId, origin: chat.origin }))).toEqual([
      { id: home3, origin: 'home' },
      { id: OWNER_HOME_1, origin: 'side' }
    ])
    expect(env.readOpenBotChats().map((row) => row.id)).not.toContain(home2)
  })

  it('shows a demoted owner Home Chat whose tab was not yet open, while never opening a host tab for a teammate Home', async () => {
    const env = await setup({ initialOwnerVisible: false })

    const home2 = await env.chats.reset('bot-1', 'owner')
    expect(env.showTab).toHaveBeenCalledWith(expect.objectContaining({ id: 'bot-1' }), OWNER_HOME_1)
    expect(env.store().isSessionTabVisible(OWNER_HOME_1)).toBe(true)
    expect(
      (await env.readSidebar()).map((chat) => ({ id: chat.chatId, origin: chat.origin }))
    ).toEqual([
      { id: home2, origin: 'home' },
      { id: OWNER_HOME_1, origin: 'side' }
    ])

    env.showTab.mockClear()
    env.closeChatTabs.mockClear()
    const nextAlice = await env.chats.reset('bot-1', ALICE)
    expect(botHome(env.bot(), ALICE)).toBe(nextAlice)
    // Non-empty teammate Home keeps its tab in the teammate's list without touching the owner's host tabs.
    expect(env.closeChatTabs).not.toHaveBeenCalled()
    expect(env.showTab).not.toHaveBeenCalled()
  })
})
