import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionStatusBlock } from '#shared/agent-session/view/structured-agent-session-status-block'
import { nativeChatNoticeLook } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { makeTestBot } from '../core/bot.test-fixture'
import { botHome, type BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BotShareNameChanges } from '../sharing/bot-share-name-changes'
import { retitleTeammateHomes } from '../core/bot-view-change-publication'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotAccountShare } from '../../../shared/bots/sharing/bot-team-shares'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { newHomeChatOf } from '../../runtime/rpc/methods/bots/chats/caller-home'
import { botChatSessions } from './bot-chat-session'
import { saveBotHomeChange, type BotStore } from '../core/bot-controller-store'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { applyBotUpdates } from '../../../shared/rpc-contract/bots-params'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { withInMemorySessions } from '../../runtime/construction/test-context/in-memory-session-store-fixture'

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
    host.mutations.setUserConversationName = async (sessionId, name, write) => {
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
      await host.mutations.setUserConversationName(ALICE_HOME, aliceHomeName, 'rename')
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
    const listed = new Set<string>()
    const showTab = vi.fn(async (_bot: Bot, sessionId: string) => {
      listed.add(sessionId)
    })
    // Moves of what showed a replaced Home: the new Home, and whether its tab was listed by then.
    const places: { moves: [string, boolean][] } = { moves: [] }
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
      flushPendingOrThrowAsync: async () => {},
      parts: withInMemorySessions({}).parts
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
      holdTabPlace: () => (next) => {
        places.moves.push([next, listed.has(next)])
      },
      isTabActive: (_bot, sessionId) => activeTab === sessionId,
      activateTab,
      closeChat: async (sessionId) => {
        await current.host.close(sessionId, 'user-close')
        if (activeTab === sessionId) {
          activeTab = 'side-chat'
        }
        return { stopped: true }
      },
      moveRunChat: async () => {},
      dropUnreadMail: async () => {}
    })
    return {
      chats,
      attach,
      host,
      switchInChat,
      created,
      showTab,
      places,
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

  it('keeps the prior tab identity when automatic Home rotation preserves offline drafts', async () => {
    const { chats, host, bot } = await setup()
    const previous = bot().chatSessionId!
    await host.tabs.setSessionTabVisibility(previous, true)
    const next = await chats.resetWhen(bot().id, previous, async () => ({
      sourceSessionId: previous,
      contextPercent: 81,
      openItems: 23
    }))
    expect(next).not.toBe(previous)
    expect(bot().chatSessionId).toBe(next)
    expect(host.tabs.isSessionTabVisible(previous)).toBe(true)
    expect(host.deps.store.getConversation(previous)?.conversationName).not.toBe('Home')
    const reads = await host.journalReads(next!)
    const itemId = agentJournalItemKey({
      provider: 'orca',
      clientMessageId: `previous-home:${previous}`
    })
    const body = await reads.itemBody(itemId)
    if (body?.kind !== 'status') {
      throw new Error('Missing previous Home status')
    }
    expect(
      nativeChatNoticeLook(structuredAgentSessionStatusBlock(body, undefined, itemId), itemId)
    ).toEqual({
      kind: 'previous-home',
      sourceSessionId: previous,
      receipt: { sequence: 1, contextPercent: 81, openItems: 23 }
    })
    expect(await reads.endedTurnCount()).toBe(0)
  })

  it('serializes automatic replacement against a manual reset and rechecks the Home pointer', async () => {
    const { chats, bot } = await setup()
    let entered = (): void => {}
    let release = (): void => {}
    const ready = new Promise<void>((resolve) => (entered = resolve))
    const held = new Promise<void>((resolve) => (release = resolve))
    const expected = bot().chatSessionId!
    const automatic = chats.resetWhen(bot().id, expected, async () => {
      entered()
      await held
      return false
    })
    await ready
    const manual = chats.reset(bot().id, 'owner')
    release()
    expect(await automatic).toBeNull()
    const next = await manual
    expect(next).not.toBe(expected)
    expect(bot().chatSessionId).toBe(next)
    expect(
      await chats.resetWhen(bot().id, expected, async () => ({
        sourceSessionId: expected
      }))
    ).toBeNull()
    expect(bot().homeRotationCount).toBeUndefined()
    expect(bot().chatSessionId).toBe(next)
  })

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
  let directory = ''
  let db: OrchestrationDb | null = null
  afterEach(() => {
    db?.close()
    db = null
    if (directory) {
      rmSync(directory, { recursive: true, force: true })
      directory = ''
    }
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

  it('the agent resets the Home it runs in, by /clear root, and refuses from any other chat', () => {
    expect(of({ caller: 'alice-home-2', callerBot: bot })).toEqual(ALICE)
    expect(of({ caller: 'owner-home', callerBot: bot })).toBe('owner')
    expect(() => of({ caller: 'alice-side', callerBot: bot })).toThrow('own Home Chat')
    expect(of({})).toBe('owner')
  })
})
