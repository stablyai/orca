import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from './bot.test-fixture'
import {
  botHome,
  botHomeOfSession,
  botHomeAgent,
  type BotHomeOf
} from '../../shared/bots/bot-home-of'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  conversationRecordReader,
  readAgentSessionRecordStore
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { readBotOwnWork } from './bot-own-chat-panes'
import { searchBotChats } from './bot-chat-search-host'
import { readBotChatTreeParts, type BotChatTreeHost } from './bot-chat-tree-host'
import { BotShareNameChanges } from './bot-share-name-changes'
import { retitleTeammateHomes } from './bot-view-change-publication'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import { readBotChatInputs } from './bot-chat-tree-base'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionNamingSnapshot } from '../native-chat/agent-session-wire/observations/structured-agent-session-status-feed-deps'
import { answerBotShare, resolveBotShareInvite } from './bot-team-share-deliveries'
import { botShareAsker } from './team-share/bot-share-chats'
import { isBotHomeTab } from '../../shared/bots/bot-home-tab'
import { botShareListedBots } from './team-share/bot-share-access'
import type { BotAccountShare } from '../../shared/bots/bot-team-shares'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { newHomeChatOf } from '../runtime/rpc/methods/bots-caller-home'
import { listBotChats } from '../runtime/rpc/methods/bots-chats'
import { botChatSessions } from './bot-chat-session'
import { saveBotHomeChange, type BotStore } from './bot-controller-store'
import { localBotHomeFilesystem } from './bot-home'
import { applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import { botRecentChatsSection, visibleBotRecentChats } from './bot-recent-chats'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'

const ALICE = { accountId: 'acct-alice' }
const BO = { accountId: 'acct-bo' }
const ALICE_HOME = '00000000-0000-4000-8000-00000000a11c'
const BO_HOME = 'bo-home'

function share(accountId: string, name: string, homeSessionId: string): BotAccountShare {
  return {
    kind: 'account',
    shareId: `share-${name}`,
    accountId,
    name,
    email: `${name.toLowerCase()}@example.com`,
    addedAt: 1,
    acceptedAt: 2,
    homeSessionId
  }
}

describe('a Home Chat for each person', () => {
  let rig: QueuedMessageTestRig | undefined
  let botsRoot: string | undefined
  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    rig = undefined
    if (botsRoot) {
      rmSync(botsRoot, { recursive: true, force: true })
      botsRoot = undefined
    }
  })

  /** `aliceHomeName`: what an older build saved on Alice's Home; null for none, as this one saves.
   *  `loaded`: whether the runtime's bots are readable yet when the record store first reads. */
  async function setup(aliceHomeName: string | null = null, loaded = true) {
    let bot: Bot = makeTestBot({
      id: 'bot-1',
      agent: 'codex',
      chatSessionId: HOST_TEST_SESSION,
      folderWorkspaceId: 'home',
      shares: [share(ALICE.accountId, 'Alice', ALICE_HOME), share(BO.accountId, 'Bo', BO_HOME)]
    })
    let bots = loaded ? [bot] : []
    // The record store reads the runtime's bots for teammates' Home titles, as its openers pass them.
    rig = await createQueuedMessageTestRig({ teammateHomeBots: () => bots })
    const current = rig
    // The rig's host names nothing; names go through the record store's own write rule.
    const host: StructuredAgentSessionHost = Object.create(current.host)
    host.setUserConversationName = async (sessionId, name, write) => {
      await current.store.setUserConversationName(sessionId, name, write)
      return null
    }
    // An in-chat harness switch, committed on the chat's own record.
    const switchInChat = async (sessionId: string, provider: Bot['agent']) => {
      await current.host.close(sessionId, 'evict')
      await current.store.updateRecord(sessionId, {
        kind: 'commit-provider-switch',
        commit: {
          provider,
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude' },
          now: 1
        }
      })
    }
    const attach = async (sessionId: string, provider: Bot['agent'] = 'codex') => {
      const attached = await current.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` },
          // In the agent's home, as its chats are.
          location: { ...HOST_TEST_LOCATION, workspaceId: 'folder:home', workspaceKind: 'folder' }
        })
      )
      expect(attached).toMatchObject({ ok: true })
      if (provider !== 'codex') {
        await switchInChat(sessionId, provider)
      }
    }
    await attach(ALICE_HOME)
    if (aliceHomeName) {
      await host.setUserConversationName(ALICE_HOME, aliceHomeName, 'rename')
    }
    const shareNames = new BotShareNameChanges()
    const retitled = vi.fn()
    shareNames.listen((change) =>
      retitleTeammateHomes({ refreshStructuredConversationTabTitle: retitled }, change)
    )
    // Every bot write, as BotController.update and setHome save it.
    const save = (next: Bot) => {
      const before = bots.find((entry) => entry.id === next.id) ?? { ...next, shares: [] }
      bot = next
      bots = [next]
      shareNames.saved(before, next)
    }
    const created: { sessionId: string; of: BotHomeOf }[] = []
    const showTab = vi.fn(async () => {})
    // The chat whose tab is the bot's home's active one; closing it makes another tab active.
    let activeTab: string | null = null
    const activateTab = vi.fn(async (_bot: Bot, sessionId: string) => {
      activeTab = sessionId
    })
    let createFails = false
    let homeSavesFail = false
    if (botsRoot) {
      rmSync(botsRoot, { recursive: true, force: true })
    }
    const root = mkdtempSync(join(tmpdir(), 'orca-bot-chat-session-'))
    botsRoot = root
    const botStore: BotStore = {
      getBots: () => [bot],
      saveBot: (next) => save(next),
      removeBot: () => false,
      getProjectGroups: () => [],
      createProjectGroup: () => {
        throw new Error('unused')
      },
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: () => null,
      flushPendingOrThrowAsync: async () => {}
    }
    const chats = botChatSessions({
      bots: {
        list: () => [bot],
        setHome: async (id, of, home, agent) => {
          if (homeSavesFail) {
            throw new Error('bot_store_write_failed')
          }
          const { next } = await saveBotHomeChange(
            { filesystem: localBotHomeFilesystem, botsRoot: () => root },
            botStore,
            id,
            of,
            home,
            agent
          )
          return next
        }
      },
      host: async () => host,
      createChat: async (_bot, sessionId, of) => {
        if (createFails) {
          throw new Error('agent_unavailable')
        }
        created.push({ sessionId, of })
        await attach(sessionId)
      },
      showTab,
      isTabActive: (_bot, sessionId) => activeTab === sessionId,
      activateTab,
      closeChat: async (sessionId) => {
        await current.host.close(sessionId, 'user-close')
        if (activeTab === sessionId) {
          activeTab = 'side-chat'
        }
        return { stopped: true }
      },
      dropUnreadMail: async () => {}
    })
    return {
      chats,
      attach,
      host,
      switchInChat,
      created,
      showTab,
      activateTab,
      makeActive: (sessionId: string) => {
        activeTab = sessionId
      },
      activeTab: () => activeTab,
      failCreates: () => {
        createFails = true
      },
      failHomeSaves: () => {
        homeSavesFail = true
      },
      retitled,
      bot: () => bot,
      // The bots becoming readable, through the save that signals their share rows' titles.
      load: () => save(bot),
      // BotController.update, as share deliveries and Settings writes go through it.
      bots: {
        list: () => [bot],
        update: async (
          _id: string,
          edit: (saved: Bot) => Partial<Pick<Bot, 'shares' | 'agent'>>
        ): Promise<void> => {
          save(applyBotUpdates(bot, edit(bot)))
        }
      },
      // Simulates a bot record written by an older host before `chatAgent`/`homeAgent` existed.
      patchLegacyBot: (patch: Partial<Bot>) => {
        save({ ...bot, ...patch })
      },
      remove: (accountId: string) => {
        save({
          ...bot,
          shares: bot.shares?.filter(
            (entry) => entry.kind !== 'account' || entry.accountId !== accountId
          )
        })
      }
    }
  }

  it('resets only that person’s Home, leaving the owner’s and other teammates’ pointers as they were', async () => {
    const { chats, created, showTab, bot } = await setup()
    const before = JSON.stringify({ owner: bot().chatSessionId, bo: botHome(bot(), BO) })
    const next = await chats.reset('bot-1', ALICE)
    expect(next).not.toBe(ALICE_HOME)
    expect(botHome(bot(), ALICE)).toBe(next)
    expect(JSON.stringify({ owner: bot().chatSessionId, bo: botHome(bot(), BO) })).toBe(before)
    expect(created).toEqual([{ sessionId: next, of: ALICE }])
    // A teammate's Home is a side-chat tab on the owner's computer: nothing reopens it.
    expect(showTab).not.toHaveBeenCalled()
    // The new Home is stored unnamed and read as hers; the one it replaced is an ordinary chat.
    expect(raw(next)?.conversationName).toBeUndefined()
    expect(rig!.store.getConversation(next)?.conversationName).toBe('Alice’s Home')
    expect(rig!.store.getConversation(ALICE_HOME)?.conversationName).not.toBe('Alice’s Home')
  })

  // The record as stored, not as reads title it.
  const raw = (sessionId: string) => {
    const selected = rig!.store.selectWritableRecord(sessionId)
    return selected.kind === 'writable' ? selected.record : null
  }
  // The cloud's share_resolved for Alice, carrying `name`, as the connector hands it over.
  // The cloud's share_resolved for Alice, carrying `name`, as the connector hands it over.
  const nameArrives = async (bots: Parameters<typeof resolveBotShareInvite>[0], name: string) => {
    const delivery: Parameters<typeof resolveBotShareInvite>[1] = {
      kind: 'share_resolved',
      deliveryId: `share-named:${name}`,
      expiresAt: Number.MAX_SAFE_INTEGER,
      conversation: { source: 'orca', externalId: 'share-Alice' },
      shareId: 'share-Alice',
      botId: 'bot-1',
      email: 'alice@example.com',
      accountId: ALICE.accountId,
      name
    }
    expect(await resolveBotShareInvite(bots, delivery)).toBe(true)
  }
  const unnamed = async (bots: Parameters<typeof nameArrives>[0]) =>
    bots.update('bot-1', (saved) => ({
      shares: saved.shares?.map((entry) =>
        entry.kind === 'account' && entry.accountId === ALICE.accountId
          ? { ...entry, name: undefined }
          : entry
      )
    }))
  // The owner's chat host as bots.chatTree, bots.chats.own and bots.chats.search read it, through the
  // runtime's chats-tree index (kept for the whole test, as the runtime keeps one).
  let treeHost: BotChatTreeHost | null = null
  let directory = ''
  let db: OrchestrationDb | null = null
  afterEach(() => {
    db?.close()
    db = null
    treeHost = null
    if (directory) {
      rmSync(directory, { recursive: true, force: true })
      directory = ''
    }
  })
  const hostOf = (bot: () => Bot): BotChatTreeHost => {
    if (treeHost) {
      return treeHost
    }
    directory = mkdtempSync(join(tmpdir(), 'teammate-home-names-'))
    const opened = new OrchestrationDb(join(directory, 'orchestration.db'))
    db = opened
    const reads = {
      bots: () => [bot()],
      sessionRecords: async () => conversationRecordReader(rig!.store),
      db: () => opened,
      backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
      externalConversations: () => [],
      chatTabs: async () => [],
      statusRows: () => [],
      automations: () => [],
      automationRuns: () => new Map(),
      recordedWorkers: async () => [],
      dispatchWorkers: async () => []
    }
    treeHost = {
      ...reads,
      index: createBotChatTreeIndex({
        bots: reads.bots,
        records: () => conversationRecordReader(rig!.store),
        db: reads.db,
        backgroundRuns: reads.backgroundRuns,
        inputs: (entry) => readBotChatInputs(reads, entry),
        changed: () => {}
      })
    }
    return treeHost
  }
  // What every reader shows the owner for Alice's Home: records (Items, chat lists, tab titles), the
  // host's naming feed (tab switcher, Cmd+K, the board, usage-limit stops), the chats tree, the agent
  // row's line and search.
  const shown = async (bot: () => Bot) => {
    const feed = structuredAgentSessionNamingSnapshot(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the naming snapshot reads only these two.
      {
        getConversation: (id: string) => rig!.store.getConversation(id),
        listConversations: () => rig!.store.listConversations()
      } as never
    )
    const host = hostOf(bot)
    const parts = await readBotChatTreeParts(host, { botId: 'bot-1' })
    const found = await searchBotChats(
      { ...host, treeParts: async () => parts, contentMatches: async () => [] },
      { botId: 'bot-1', query: 'alice' }
    )
    return {
      record: rig!.store.getRecord(ALICE_HOME)?.conversationName,
      listed: rig!.store.listRecords().find((entry) => entry.sessionId === ALICE_HOME)
        ?.conversationName,
      feed:
        feed.type === 'snapshot'
          ? feed.conversationNames?.find((entry) => entry.sessionId === ALICE_HOME)
              ?.conversationName
          : undefined,
      tree: parts.tree.chats.find((chat) => chat.chatId === ALICE_HOME)?.title,
      line: (await readBotOwnWork(host)).chats['bot-1']?.map((chat) => chat.title),
      search: found.chats.find((chat) => chat.chatId === ALICE_HOME)?.title
    }
  }
  const everywhere = (name: string) => ({
    record: name,
    listed: name,
    feed: name,
    tree: name,
    line: expect.arrayContaining([name]),
    search: name
  })

  it('shows an older build’s email-named Home by no email, then by the name that arrives, writing nothing', async () => {
    const { bot, bots } = await setup('alice@example.com’s Home')
    await unnamed(bots)
    // Searching "alice" finds no unnamed teammate's Home: it is named by no email.
    expect(await shown(bot)).toEqual({ ...everywhere('Teammate’s Home'), search: undefined })
    const stored = raw(ALICE_HOME)
    await nameArrives(bots, 'Alice Lee')
    expect(await shown(bot)).toEqual(everywhere('Alice Lee’s Home'))
    // The same stored row, untouched: nothing was written, so a quit mid-update loses nothing.
    expect(raw(ALICE_HOME)).toBe(stored)
  })

  it('keeps an unnamed teammate’s email out of the agent prompt recent-chats block', async () => {
    const { bot, bots } = await setup('alice@example.com’s Home')
    await unnamed(bots)
    const host = hostOf(bot)
    const recentSection = () => {
      const rows = listBotChats(
        conversationRecordReader(rig!.store),
        host.db(),
        bot(),
        HOST_TEST_SESSION,
        host.backgroundRuns
      )
      const now = rows.reduce((max, row) => Math.max(max, row.lastActivityAt), 0)
      const candidates = rows.map((row) => ({
        id: row.id,
        title: row.title,
        lastActivityAt: row.lastActivityAt,
        lastSaid: row.lastSaid,
        workers: [],
        self: row.self
      }))
      return botRecentChatsSection(bot().name, visibleBotRecentChats(candidates, now), now)
    }

    const unnamedSection = recentSection()
    expect(unnamedSection?.text).toContain('Teammate’s Home')
    expect(unnamedSection?.text).not.toContain('alice@example.com')

    await nameArrives(bots, 'Alice Lee')
    const namedSection = recentSection()
    expect(namedSection?.text).toContain('Alice Lee’s Home')
    expect(namedSection?.text).not.toContain('alice@example.com')
  })

  it('shows a rename from Alice to Alice Lee everywhere, with the chat host closed or open', async () => {
    const { bot, bots, host, retitled } = await setup()
    expect(await shown(bot)).toEqual(everywhere('Alice’s Home'))
    // Closed: nothing to tell; the next read, cached tree included, is already right.
    await nameArrives(bots, 'Alice Lee')
    expect(await shown(bot)).toEqual(everywhere('Alice Lee’s Home'))
    // Open: what holds the title in memory hears of it, from the one share-names signal.
    setStructuredAgentSessionHost(host)
    const published = vi.spyOn(host, 'publishConversationName').mockImplementation(() => {})
    await nameArrives(bots, 'Alice Kim')
    expect(published).toHaveBeenCalledWith(ALICE_HOME)
    expect(retitled).toHaveBeenCalledWith('folder:home', ALICE_HOME)
    expect(await shown(bot)).toEqual(everywhere('Alice Kim’s Home'))
    // Bot Items' chat title reads the installed host's records.
    expect(readAgentSessionRecordStore()?.getRecord(ALICE_HOME)?.conversationName).toBe(
      'Alice Kim’s Home'
    )
    expect(raw(ALICE_HOME)?.conversationName).toBeUndefined()
  })

  it('titles a Home read before the bots load once they load, through the share-names signal', async () => {
    const { bot, host, retitled, load } = await setup(null, false)
    setStructuredAgentSessionHost(host)
    const published = vi.spyOn(host, 'publishConversationName').mockImplementation(() => {})
    expect(rig!.store.getConversation(ALICE_HOME)?.conversationName).not.toBe('Alice’s Home')
    load()
    expect(published).toHaveBeenCalledWith(ALICE_HOME)
    expect(retitled).toHaveBeenCalledWith('folder:home', ALICE_HOME)
    expect(await shown(bot)).toEqual(everywhere('Alice’s Home'))
  })

  it.each(['removed', 'declined'] as const)(
    'drops the title everywhere once the share is %s, telling an open host',
    async (end) => {
      const { bot, bots, host, retitled, remove } = await setup()
      expect(await shown(bot)).toEqual(everywhere('Alice’s Home'))
      setStructuredAgentSessionHost(host)
      const published = vi.spyOn(host, 'publishConversationName').mockImplementation(() => {})
      if (end === 'removed') {
        remove(ALICE.accountId)
      } else {
        // Not accepted yet (the first answer stands), so the teammate may still decline.
        await bots.update('bot-1', (saved) => ({
          shares: saved.shares?.map((entry) => ({ ...entry, acceptedAt: undefined }))
        }))
        await answerBotShare(
          bots,
          {
            botId: 'bot-1',
            shareId: 'share-Alice',
            accountId: ALICE.accountId,
            answer: 'declined'
          },
          3
        )
      }
      expect(published).toHaveBeenCalledWith(ALICE_HOME)
      expect(retitled).toHaveBeenCalledWith('folder:home', ALICE_HOME)
      const after = await shown(bot)
      expect(after.record).toBeUndefined()
      expect(after.feed ?? null).toBeNull()
      expect(after.tree).not.toBe('Alice’s Home')
    }
  )

  it('keeps a name the owner gave the Home, and never names it from its content', async () => {
    const { bot, bots, host } = await setup()
    expect(
      await rig!.store.compareAndSetConversationName(ALICE_HOME, 'Fix the build', null)
    ).toBeNull()
    expect(raw(ALICE_HOME)?.conversationName).toBeUndefined()
    await host.setUserConversationName(ALICE_HOME, 'Pairing with Alice', 'rename')
    await nameArrives(bots, 'Alice Lee')
    expect(await shown(bot)).toEqual(everywhere('Pairing with Alice'))
    expect(
      botShareAsker(bot(), { kind: 'bot-share', botId: 'bot-1', accountId: ALICE.accountId })
    ).toMatchObject({ name: 'Alice Lee' })
  })

  it('a replaced Home gives up the name an older build saved by email', async () => {
    const { chats, bots } = await setup('alice@example.com’s Home')
    await nameArrives(bots, 'Alice Lee')
    const next = await chats.reset('bot-1', ALICE)
    expect(rig!.store.getConversation(next)?.conversationName).toBe('Alice Lee’s Home')
    expect(raw(ALICE_HOME)?.conversationName).toBeUndefined()
  })

  it('opens a teammate’s Home as it is, with no tab shown, and the owner’s with its tab', async () => {
    const { chats, showTab } = await setup()
    expect(await chats.ensure('bot-1', ALICE)).toBe(ALICE_HOME)
    expect(await chats.withChat('bot-1', ALICE, (sessionId) => sessionId)).toBe(ALICE_HOME)
    expect(showTab).not.toHaveBeenCalled()
    expect(await chats.ensure('bot-1', 'owner')).toBe(HOST_TEST_SESSION)
    expect(showTab).toHaveBeenCalledTimes(1)
  })

  it('opens the very id the share projects as their Home, so their tab is the Home tab', async () => {
    const { chats, bot } = await setup()
    // The ids bots.chat.open hands the teammate's tab: on a first open, and after a reset.
    const isTheirHomeTab = (opened: string) => {
      const [projected] = botShareListedBots([bot()], {
        botId: 'bot-1',
        accountId: ALICE.accountId
      })
      expect(projected.chatSessionId).toBe(opened)
      // The tab opened for it is keyed by that id: the pin, accent and banner read it so.
      const tab = { contentType: 'agent-session' as const, entityId: opened }
      expect(isBotHomeTab(tab, projected)).toBe(true)
      expect(botHomeOfSession(projected, opened)).toBe('owner')
    }
    isTheirHomeTab(await chats.withChat('bot-1', ALICE, (sessionId) => sessionId))
    isTheirHomeTab(await chats.reset('bot-1', ALICE))
  })

  it('makes the new Home active only where the old Home was the active tab', async () => {
    const { chats, activateTab, makeActive, activeTab } = await setup()
    makeActive(HOST_TEST_SESSION)
    const next = await chats.reset('bot-1', 'owner')
    expect(activateTab).toHaveBeenCalledTimes(1)
    expect(activeTab()).toBe(next)

    makeActive('side-chat')
    await chats.reset('bot-1', 'owner')
    expect(activateTab).toHaveBeenCalledTimes(1)
    expect(activeTab()).toBe('side-chat')
  })

  it('starts a new Home from its handoff, ahead of mail sent while it resets', async () => {
    const { chats, host } = await setup()
    const replaced = await chats.ensure('bot-1', 'owner')
    const reached: { sessionId: string; body: string }[] = []
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    let gated = false
    const send = host.send.bind(host)
    host.send = async (caller, params) => {
      if (!gated) {
        gated = true
        await gate
      }
      reached.push({ sessionId: params.envelope.sessionId, body: JSON.stringify(params.body) })
      return send(caller, params)
    }
    let done = false
    const resetting = chats.reset('bot-1', 'owner', 'Open: the PR 12 review.').finally(() => {
      done = true
    })
    // Mail for the Home arrives while the reset still holds it.
    void chats.sendToChat('bot-1', 'owner', 'A worker report').catch(() => {})
    await vi.waitFor(() => expect(gated).toBe(true))
    // Event-loop turns, not time: were the Home let go before admission, the mail would get through.
    for (let turn = 0; turn < 50; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(done).toBe(false)
    expect(reached).toEqual([])
    release()
    const next = await resetting
    await vi.waitFor(() => expect(reached).toHaveLength(2))
    expect(reached.map((entry) => entry.sessionId)).toEqual([next, next])
    expect(reached[0].body).toContain('Open: the PR 12 review.')
    expect(reached[0].body).toContain(`orca bot chats open ${replaced}`)
    expect(reached[1].body).toContain('A worker report')
  })

  it('reports a handoff the new Home refused, keeping the new Home', async () => {
    const { chats, host, bot } = await setup()
    const replaced = await chats.ensure('bot-1', 'owner')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reset reads only ok and refusal.message.
    host.send = async () => ({ ok: false, refusal: { message: 'journal write failed' } }) as never
    await expect(chats.reset('bot-1', 'owner', 'Open: the PR 12 review.')).rejects.toThrow(
      'did not take its handoff: journal write failed'
    )
    expect(bot().chatSessionId).not.toBe(replaced)
  })

  it('makes the old Home active again when its replacement cannot be made', async () => {
    const { chats, makeActive, activeTab, failCreates } = await setup()
    makeActive(HOST_TEST_SESSION)
    failCreates()
    await expect(chats.reset('bot-1', 'owner')).rejects.toThrow('agent_unavailable')
    expect(activeTab()).toBe(HOST_TEST_SESSION)
  })

  it('still resets when the new Home cannot be made active', async () => {
    const { chats, activateTab, makeActive, bot } = await setup()
    makeActive(HOST_TEST_SESSION)
    activateTab.mockRejectedValueOnce(new Error('window_gone'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const next = await chats.reset('bot-1', 'owner')
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
    expect(bot().chatSessionId).toBe(next)
  })

  it('makes no chat for a removed teammate', async () => {
    const { chats, created, remove } = await setup()
    remove(ALICE.accountId)
    await expect(chats.reset('bot-1', ALICE)).rejects.toThrow('bot_not_shared')
    await expect(chats.ensure('bot-1', ALICE)).rejects.toThrow('bot_not_shared')
    expect(created).toEqual([])
  })

  it('adopts a continuation chat on another bot agent as the new owner Home', async () => {
    const { chats, attach, host, bot } = await setup()
    const continued = '00000000-0000-4000-8000-00000000c001'
    await attach(continued, 'claude')
    await host.setSessionTabVisibility(continued, true)

    // Refuses adopting a teammate's Home or a mismatched replaced session id.
    expect(await chats.adoptContinuedHome('bot-1', 'owner', HOST_TEST_SESSION, ALICE_HOME)).toBe(
      false
    )
    expect(await chats.adoptContinuedHome('bot-1', 'owner', 'other-session', continued)).toBe(false)
    expect(await chats.adoptContinuedHome('bot-1', 'owner', HOST_TEST_SESSION, continued)).toBe(
      true
    )
    expect(bot().chatSessionId).toBe(continued)
    expect(bot().agent).toBe('claude')
    expect(await chats.ensure('bot-1', 'owner')).toBe(continued)
  })

  it('keeps a Home whose chat switched harness in-chat, leaving the bot on its agent', async () => {
    const { chats, switchInChat, created, bot } = await setup()
    const home = await chats.reset('bot-1', 'owner')
    await switchInChat(home, 'claude')
    expect(await chats.ensure('bot-1', 'owner')).toBe(home)
    expect(await chats.withChat('bot-1', 'owner', (sessionId) => sessionId)).toBe(home)
    expect(created).toHaveLength(1)
    expect(bot()).toMatchObject({ agent: 'codex', chatSessionId: home, chatAgent: 'codex' })
  })

  it('keeps a Home switched in-chat once Settings moves to the agent it already runs', async () => {
    const { chats, switchInChat, created, bot, bots } = await setup()
    const home = await chats.reset('bot-1', 'owner')
    await switchInChat(home, 'claude')
    await bots.update('bot-1', () => ({ agent: 'claude' }))
    expect(await chats.ensure('bot-1', 'owner')).toBe(home)
    expect(await chats.withChat('bot-1', 'owner', (sessionId) => sessionId)).toBe(home)
    expect(created).toHaveLength(1)
    expect(bot()).toMatchObject({ agent: 'claude', chatSessionId: home, chatAgent: 'claude' })
  })

  it('replaces each Home on its next open once Settings changes the agent it was made for', async () => {
    const { chats, created, bot, bots } = await setup()
    const owner = await chats.reset('bot-1', 'owner')
    const alice = await chats.reset('bot-1', ALICE)
    await bots.update('bot-1', () => ({ agent: 'claude' }))
    expect(created).toHaveLength(2)
    const nextOwner = await chats.ensure('bot-1', 'owner')
    const nextAlice = await chats.withChat('bot-1', ALICE, (sessionId) => sessionId)
    expect([nextOwner, nextAlice]).not.toContain(owner)
    expect(nextAlice).not.toBe(alice)
    expect(created.slice(2)).toEqual([
      { sessionId: nextOwner, of: 'owner' },
      { sessionId: nextAlice, of: ALICE }
    ])
    expect([botHomeAgent(bot(), 'owner'), botHomeAgent(bot(), ALICE)]).toEqual(['claude', 'claude'])
  })

  it('keeps legacy owner and teammate Homes already switched in-chat before first open', async () => {
    const { chats, switchInChat, created, bot } = await setup()
    expect(botHomeAgent(bot(), 'owner')).toBeUndefined()
    expect(botHomeAgent(bot(), ALICE)).toBeUndefined()
    await switchInChat(HOST_TEST_SESSION, 'claude')
    await switchInChat(ALICE_HOME, 'claude')
    expect(await chats.ensure('bot-1', 'owner')).toBe(HOST_TEST_SESSION)
    expect(await chats.ensure('bot-1', ALICE)).toBe(ALICE_HOME)
    expect(await chats.ensure('bot-1', 'owner')).toBe(HOST_TEST_SESSION)
    expect(await chats.ensure('bot-1', ALICE)).toBe(ALICE_HOME)
    expect(created).toEqual([])
    expect(bot()).toMatchObject({ chatSessionId: HOST_TEST_SESSION, chatAgent: 'codex' })
    expect(botHomeAgent(bot(), ALICE)).toBe('codex')
  })

  it('replaces legacy unswitched and in-chat-switched Homes when Settings changes agent before first open', async () => {
    const unswitched = await setup()
    await unswitched.bots.update('bot-1', () => ({ agent: 'claude' }))
    expect([
      botHomeAgent(unswitched.bot(), 'owner'),
      botHomeAgent(unswitched.bot(), ALICE)
    ]).toEqual(['codex', 'codex'])
    const nextOwner = await unswitched.chats.ensure('bot-1', 'owner')
    const nextAlice = await unswitched.chats.ensure('bot-1', ALICE)
    expect(nextOwner).not.toBe(HOST_TEST_SESSION)
    expect(nextAlice).not.toBe(ALICE_HOME)
    expect(unswitched.created).toEqual([
      { sessionId: nextOwner, of: 'owner' },
      { sessionId: nextAlice, of: ALICE }
    ])
    expect([
      botHomeAgent(unswitched.bot(), 'owner'),
      botHomeAgent(unswitched.bot(), ALICE)
    ]).toEqual(['claude', 'claude'])

    await rig?.dispose()
    rig = undefined

    const switched = await setup()
    await switched.switchInChat(HOST_TEST_SESSION, 'gemini')
    await switched.switchInChat(ALICE_HOME, 'gemini')
    await switched.bots.update('bot-1', () => ({ agent: 'claude' }))
    expect([botHomeAgent(switched.bot(), 'owner'), botHomeAgent(switched.bot(), ALICE)]).toEqual([
      'codex',
      'codex'
    ])
    const replacedOwner = await switched.chats.ensure('bot-1', 'owner')
    const replacedAlice = await switched.chats.ensure('bot-1', ALICE)
    expect(replacedOwner).not.toBe(HOST_TEST_SESSION)
    expect(replacedAlice).not.toBe(ALICE_HOME)
    expect(switched.created).toEqual([
      { sessionId: replacedOwner, of: 'owner' },
      { sessionId: replacedAlice, of: ALICE }
    ])
    expect([botHomeAgent(switched.bot(), 'owner'), botHomeAgent(switched.bot(), ALICE)]).toEqual([
      'claude',
      'claude'
    ])
  })

  it('replaces a legacy unswitched Home whose bot agent already changed before upgrade', async () => {
    const { chats, patchLegacyBot, created, bot } = await setup()
    patchLegacyBot({ agent: 'claude' })
    expect(botHomeAgent(bot(), 'owner')).toBeUndefined()
    const nextOwner = await chats.ensure('bot-1', 'owner')
    expect(nextOwner).not.toBe(HOST_TEST_SESSION)
    expect(created).toEqual([{ sessionId: nextOwner, of: 'owner' }])
    expect(bot()).toMatchObject({ agent: 'claude', chatSessionId: nextOwner, chatAgent: 'claude' })
  })

  it('replaces an unswitched legacy Home after two Settings changes return to the pre-upgrade agent while keeping an in-chat-switched Home', async () => {
    const unswitched = await setup()
    unswitched.patchLegacyBot({ agent: 'claude' })
    await unswitched.bots.update('bot-1', () => ({ agent: 'gemini' }))
    await unswitched.bots.update('bot-1', () => ({ agent: 'claude' }))
    expect(botHomeAgent(unswitched.bot(), 'owner')).toBe('claude')
    const nextOwner = await unswitched.chats.ensure('bot-1', 'owner')
    expect(nextOwner).not.toBe(HOST_TEST_SESSION)
    expect(unswitched.created).toEqual([{ sessionId: nextOwner, of: 'owner' }])
    expect(unswitched.bot()).toMatchObject({
      agent: 'claude',
      chatSessionId: nextOwner,
      chatAgent: 'claude'
    })

    await rig?.dispose()
    rig = undefined

    const switched = await setup()
    const home = await switched.chats.reset('bot-1', 'owner')
    await switched.switchInChat(home, 'claude')
    expect(await switched.chats.ensure('bot-1', 'owner')).toBe(home)
    expect(switched.created).toHaveLength(1)
  })

  it('stamps unrecorded teammate Homes via saveBotHomeChange when adopting an owner continuation on another agent', async () => {
    const { chats, attach, host, switchInChat, created, bot } = await setup()
    expect(botHomeAgent(bot(), ALICE)).toBeUndefined()
    await switchInChat(ALICE_HOME, 'gemini')
    const continued = '00000000-0000-4000-8000-00000000c002'
    await attach(continued, 'claude')
    await host.setSessionTabVisibility(continued, true)
    expect(await chats.adoptContinuedHome('bot-1', 'owner', HOST_TEST_SESSION, continued)).toBe(
      true
    )
    expect(bot().agent).toBe('claude')
    expect(botHomeAgent(bot(), ALICE)).toBe('codex')
    const nextAlice = await chats.ensure('bot-1', ALICE)
    expect(nextAlice).not.toBe(ALICE_HOME)
    expect(created).toEqual([{ sessionId: nextAlice, of: ALICE }])
    expect(botHomeAgent(bot(), ALICE)).toBe('claude')
  })

  it('opens a Home saved before its agent was recorded when recording that agent fails', async () => {
    const { chats, failHomeSaves, created, bot } = await setup()
    failHomeSaves()
    expect(await chats.ensure('bot-1', 'owner')).toBe(HOST_TEST_SESSION)
    expect(await chats.withChat('bot-1', 'owner', (sessionId) => sessionId)).toBe(HOST_TEST_SESSION)
    expect(created).toEqual([])
    expect(botHomeAgent(bot(), 'owner')).toBeUndefined()
  })
})

describe('whose Home New Home Chat resets', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the choice reads only these fields.
  const bot = {
    id: 'bot-1',
    chatSessionId: 'owner-home',
    shares: [share(ALICE.accountId, 'Alice', 'alice-home'), share(BO.accountId, 'Bo', 'bo-home')]
  } as Bot
  // `alice-home-2` is her Home continued by /clear; its root is the pointer.
  const rootOf = (id: string) => (id === 'alice-home-2' ? 'alice-home' : id)
  const of = (input: Partial<Parameters<typeof newHomeChatOf>[0]>) =>
    newHomeChatOf({ scope: null, bot, caller: undefined, callerBot: null, rootOf, ...input })

  it('a teammate’s share names their own Home, whatever chat the call names', () => {
    expect(of({ scope: ALICE, caller: 'bo-home', callerBot: bot })).toEqual(ALICE)
    expect(of({ scope: ALICE, caller: 'owner-home', callerBot: bot })).toEqual(ALICE)
  })

  it('the agent resets the Home it runs in, by /clear root, and refuses from any other chat', () => {
    expect(of({ caller: 'alice-home-2', callerBot: bot })).toEqual(ALICE)
    expect(of({ caller: 'owner-home', callerBot: bot })).toBe('owner')
    expect(() => of({ caller: 'alice-side', callerBot: bot })).toThrow('own Home Chat')
    expect(of({})).toBe('owner')
  })
})
