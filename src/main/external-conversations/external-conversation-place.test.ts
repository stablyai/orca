import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isConnectorChatOrigin, type BotChatTreeChat } from '../../shared/bots/bot-chat-tree'
import { BotChatTreeReadSchema } from '../../shared/bots/chat-tree/bot-chat-tree-schema'
import { botChatPlace } from '../../shared/bots/bot-chat-tree-view'
import type {
  ConnectorSource,
  ExternalConversationLink
} from '../../shared/connectors/external-conversation-link'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { buildBotChatBase } from '../bots/chat-tree/bot-chat-tree-base'
import { makeTestBot } from '../bots/bot.test-fixture'
import { createLarkPlaceNamer, findLarkPersonName } from '../lark/lark-identity-lookup'
import { LarkStateStore } from '../lark/lark-state-store'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { ConversationBots } from './external-conversation-bots'
import {
  chatPaneKey,
  type ConversationChat,
  type ConversationChatHost
} from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import { findLink, type ExternalConversationLinkStore } from './external-conversation-links'
import {
  conversationPlaceLabel,
  createCachedCloudPlaceNamer,
  nameConversationPlace,
  nameLinkedPlace,
  type ConversationPlaceNamer
} from './external-conversation-place'
import { ExternalConversationSeam } from './external-conversation-seam'
import type { ConversationKey } from './external-conversation-types'

const FOLDER_ID = 'folder-bot-harbor'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
const BOT_ID = 'bot-harbor'

type FolderRecord = { id: string; externalConversations?: ExternalConversationLink[] }

function makeStore(initial: ExternalConversationLink[] = []) {
  const folders = new Map<string, FolderRecord>([
    [FOLDER_ID, { id: FOLDER_ID, externalConversations: initial }]
  ])
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [...folders.values()],
    getFolderWorkspace: (id) => folders.get(id),
    updateFolderWorkspace: (id, patch) => {
      const current = folders.get(id)
      if (current) {
        folders.set(id, { ...current, ...patch })
      }
    }
  }
  return { store, folders }
}

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

describe('connector conversation place naming', () => {
  it('names Telegram groups from chat.title and DMs from senderName, falling back to null when unnamed', () => {
    expect(
      conversationPlaceLabel(
        'telegram',
        { kind: 'group_message', id: 'Ops Alerts' },
        { userId: 'u1', name: 'Kenji Sato' }
      )
    ).toBe('Ops Alerts')
    expect(
      conversationPlaceLabel(
        'telegram',
        { kind: 'direct_message', id: '@harbor_bot' },
        { userId: 'u1', name: 'Kenji Sato' }
      )
    ).toBe('Kenji Sato')
    // No group title -> telegram-bridge falls back to @botUsername; don't show that as a place.
    expect(
      conversationPlaceLabel(
        'telegram',
        { kind: 'group_message', id: '@harbor_bot' },
        { userId: 'u1', name: 'Kenji Sato' }
      )
    ).toBeNull()
    // Generic Telegram displayNameOf fallback produces no extra place label.
    expect(
      conversationPlaceLabel(
        'telegram',
        { kind: 'direct_message', id: '@harbor_bot' },
        { userId: 'u1', name: 'Someone' }
      )
    ).toBeNull()
  })

  it('shows no place name for iMessage (icon only) and ignores prototype keys in isConnectorChatOrigin', () => {
    expect(
      conversationPlaceLabel(
        'imessage',
        { kind: 'direct_message', id: 'imessage:gen-uuid-1' },
        { userId: 'gen-uuid-1', name: 'alex@example.com' }
      )
    ).toBeNull()
    expect(
      conversationPlaceLabel(
        'imessage',
        { kind: 'direct_message', id: 'alex@example.com' },
        { userId: 'gen-uuid-1' }
      )
    ).toBeNull()
    expect(isConnectorChatOrigin('imessage')).toBe(true)
    expect(isConnectorChatOrigin('toString')).toBe(false)
    expect(isConnectorChatOrigin('constructor')).toBe(false)
  })

  it('names Discord channels directly or through the cached cloud resolver, and falls back to null when unresolved', async () => {
    expect(conversationPlaceLabel('discord', { kind: 'channel', id: 'backend-ci' })).toBe(
      '#backend-ci'
    )
    expect(conversationPlaceLabel('discord', { kind: 'channel', id: '#backend-ci' })).toBe(
      '#backend-ci'
    )
    expect(
      conversationPlaceLabel(
        'discord',
        { kind: 'direct_message', id: '123456789012345678' },
        { userId: '987654321098765432', name: 'Devon Park' }
      )
    ).toBe('Devon Park')

    let clock = 1_000
    const resolver = vi.fn(async (_botId: string, source: string, _role: string, id: string) => {
      if (id === '888888888888888888') {
        throw new Error('cloud unavailable')
      }
      return {
        ref: `${source}:g1:${id}`,
        label: id === '123456789012345678' ? '#backend-ci' : id
      }
    })
    const cachedCloud = createCachedCloudPlaceNamer(
      () => resolver,
      () => clock
    )
    const discordKey: ConversationKey = {
      source: 'discord',
      externalId: 'g1:123456789012345678:t1'
    }

    const [first, second] = await Promise.all([
      nameConversationPlace(
        discordKey,
        { kind: 'channel', id: '123456789012345678' },
        BOT_ID,
        cachedCloud
      ),
      nameConversationPlace(
        discordKey,
        { kind: 'channel', id: '123456789012345678' },
        BOT_ID,
        cachedCloud
      )
    ])
    expect(first).toBe('#backend-ci')
    expect(second).toBe('#backend-ci')
    // Concurrent and repeated lookups share one cloud call.
    expect(resolver).toHaveBeenCalledTimes(1)
    expect(
      await nameConversationPlace(
        discordKey,
        { kind: 'channel', id: '123456789012345678' },
        BOT_ID,
        cachedCloud
      )
    ).toBe('#backend-ci')
    expect(resolver).toHaveBeenCalledTimes(1)

    // Raw snowflake returned by cloud is treated as no name and cached briefly (5 min).
    expect(
      await nameConversationPlace(
        discordKey,
        { kind: 'channel', id: '999999999999999999' },
        BOT_ID,
        cachedCloud
      )
    ).toBeNull()
    // Failing cloud lookup is cached for 5 min so inbound messages do not hammer the API, then retried.
    expect(
      await nameConversationPlace(
        discordKey,
        { kind: 'channel', id: '888888888888888888' },
        BOT_ID,
        cachedCloud
      )
    ).toBeNull()
    const callsAfterFail = resolver.mock.calls.length
    clock += 60_000
    expect(
      await nameConversationPlace(
        discordKey,
        { kind: 'channel', id: '888888888888888888' },
        BOT_ID,
        cachedCloud
      )
    ).toBeNull()
    expect(resolver).toHaveBeenCalledTimes(callsAfterFail)
    clock += 5 * 60_000
    expect(
      await nameConversationPlace(
        discordKey,
        { kind: 'channel', id: '888888888888888888' },
        BOT_ID,
        cachedCloud
      )
    ).toBeNull()
    expect(resolver).toHaveBeenCalledTimes(callsAfterFail + 1)
  })

  it('names Feishu/Lark groups via cached REST lookup (with 5-min negative caching) and DMs from existing owner/member/seen data', async () => {
    let clock = 1_000
    const getChat = vi.fn(async (chatId: string) =>
      chatId === 'oc_group_1' ? { chatId, name: 'Platform Infra' } : null
    )
    const stateStore = new LarkStateStore(':memory:')
    stateStore.recordSeenPerson('cli_app', 'ou_seen', 'Mei Lin', 1_000)
    const bot = makeTestBot({
      id: BOT_ID,
      members: [{ id: 'ou_member', name: 'Hao Zhang', source: 'lark', workspaceId: 'cli_app' }]
    })
    const app = {
      installationId: 'inst-1',
      appId: 'cli_app',
      appSecret: 'secret',
      region: 'feishu' as const,
      botId: BOT_ID,
      ownerOpenId: 'ou_owner',
      ownerName: 'Lin Wei',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    const namer = createLarkPlaceNamer(
      new Map([['cli_app', app]]),
      new Map([['cli_app', { getChat }]]),
      stateStore,
      { getBots: () => [bot], now: () => clock }
    )

    const [g1, g2] = await Promise.all([
      namer.resolve('cli_app:omt_1', { kind: 'channel', id: 'oc_group_1' }),
      namer.resolve('cli_app:omt_1', { kind: 'channel', id: 'oc_group_1' })
    ])
    expect(g1).toBe('Platform Infra')
    expect(g2).toBe('Platform Infra')
    expect(getChat).toHaveBeenCalledTimes(1)
    clock = 2_000
    expect(await namer.resolve('cli_app:omt_1', { kind: 'channel', id: 'oc_group_1' })).toBe(
      'Platform Infra'
    )
    expect(getChat).toHaveBeenCalledTimes(1)
    expect(await namer.resolve('cli_app:omt_2', { kind: 'channel', id: 'oc_missing' })).toBeNull()

    // Failing REST call is cached for 5 min so retries wait until the negative TTL expires.
    const flaky = vi
      .fn<() => Promise<{ chatId: string; name: string } | null>>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ chatId: 'oc_retry', name: 'Mobile Release' })
    const retryNamer = createLarkPlaceNamer(
      new Map([['cli_app', app]]),
      new Map([['cli_app', { getChat: flaky }]]),
      stateStore,
      { getBots: () => [bot], now: () => clock }
    )
    clock = 3_000
    expect(
      await retryNamer.resolve('cli_app:omt_3', { kind: 'channel', id: 'oc_retry' })
    ).toBeNull()
    clock = 60_000
    expect(
      await retryNamer.resolve('cli_app:omt_3', { kind: 'channel', id: 'oc_retry' })
    ).toBeNull()
    expect(flaky).toHaveBeenCalledTimes(1)
    clock = 3_000 + 5 * 60_000
    expect(await retryNamer.resolve('cli_app:omt_3', { kind: 'channel', id: 'oc_retry' })).toBe(
      'Mobile Release'
    )
    expect(flaky).toHaveBeenCalledTimes(2)

    // Feishu DM: resolves ownerName, bot member name, or seen person; never returns open_id or generic fallback.
    expect(
      await namer.resolve('cli_app:omt_dm', { kind: 'direct_message', id: 'oc_dm' }, 'ou_owner')
    ).toBe('Lin Wei')
    expect(findLarkPersonName('cli_app', 'ou_owner', { app, bots: [bot], stateStore })).toBe(
      'Lin Wei'
    )
    expect(findLarkPersonName('cli_app', 'ou_member', { app, bots: [bot], stateStore })).toBe(
      'Hao Zhang'
    )
    expect(findLarkPersonName('cli_app', 'ou_seen', { app, bots: [bot], stateStore })).toBe(
      'Mei Lin'
    )
    expect(findLarkPersonName('cli_app', 'ou_unknown', { app, bots: [bot], stateStore })).toBeNull()
  })

  it('keeps Slack, GitHub, and Linear place naming intact', async () => {
    const resolver = vi.fn(async () => ({ ref: 'slack:T1:C1', label: '#release-eng' }))
    const cachedCloud = createCachedCloudPlaceNamer(() => resolver)

    expect(
      await nameConversationPlace(
        { source: 'slack', externalId: 'T1:C1:1.0' },
        { kind: 'public_channel', id: 'C1' },
        BOT_ID,
        cachedCloud
      )
    ).toBe('#release-eng')
    expect(
      await nameConversationPlace(
        { source: 'slack', externalId: 'T1:D1:1.0' },
        { kind: 'direct_message', id: 'D1' },
        BOT_ID,
        cachedCloud,
        { userId: 'U1', name: 'Alex' }
      )
    ).toBeNull()
    expect(
      conversationPlaceLabel('github', { kind: 'pull_request', id: 'stablyai/orca#70748' })
    ).toBe('orca#70748')
    expect(conversationPlaceLabel('linear', { kind: 'issue', id: 'ENG-42' })).toBe('ENG-42')
  })
})

describe('old chats with no place and no-name fallback', () => {
  it('maps every connector link to its own BotChatOrigin, renders old chats without place safely, and hides extra labels when unnamed', () => {
    const bot = makeTestBot({ id: BOT_ID, folderWorkspaceId: FOLDER_ID })
    const sources: ConnectorSource[] = [
      'lark',
      'telegram',
      'discord',
      'imessage',
      'slack',
      'github',
      'linear'
    ]
    const links: ExternalConversationLink[] = [
      ...sources.map((source, index) => ({
        source,
        externalId: `ext-named-${source}`,
        sessionId: `sess-named-${source}`,
        agent: 'claude' as const,
        paneKey: chatPaneKey(`sess-named-${source}`),
        bot: { kind: 'bot' as const, botId: BOT_ID },
        title: `Named ${source}`,
        place: `Place ${index}`,
        createdAt: 1_000 + index
      })),
      // Old chats created before place naming: no `place` field at all.
      ...sources.map((source, index) => ({
        source,
        externalId: `ext-old-${source}`,
        sessionId: `sess-old-${source}`,
        agent: 'claude' as const,
        paneKey: chatPaneKey(`sess-old-${source}`),
        bot: { kind: 'bot' as const, botId: BOT_ID },
        title: `Old ${source}`,
        createdAt: 2_000 + index
      }))
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AgentSessionConversationView rows covering fields read by buildBotChatBase.
    const records = links.map((link) => ({
      sessionId: link.sessionId,
      provider: 'claude',
      title: link.title ?? '',
      location: { kind: 'folder', workspaceId: WORKTREE_ID },
      createdAt: link.createdAt,
      updatedAt: link.createdAt,
      lastActivityAt: link.createdAt,
      messageCount: 1,
      lastAsked: 'hello'
    })) as unknown as AgentSessionConversationView[]
    const byId = new Map(records.map((r) => [r.sessionId, r]))
    const recordStore: AgentSessionRecordReader = {
      getRecord: (id) => byId.get(id) ?? null,
      listRecords: () => records
    }
    const db = new OrchestrationDb(':memory:')
    cleanups.push(() => db.close())

    const build = buildBotChatBase(
      { db, backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null } },
      recordStore,
      { bot, workspaceId: WORKTREE_ID, links, automationById: new Map(), runs: [] },
      records
    )

    for (const [index, source] of sources.entries()) {
      const named = build.chats.get(`sess-named-${source}`)
      expect(named?.origin).toBe(source)
      expect(named?.originLabel).toBe(`Place ${index}`)

      const old = build.chats.get(`sess-old-${source}`)
      expect(old?.origin).toBe(source)
      expect(old?.originLabel).toBeUndefined()

      const makeChat = (originLabel?: string): BotChatTreeChat => ({
        chatId: `chat-${source}`,
        title: 'Deploy progress',
        origin: source,
        ...(originLabel ? { originLabel } : {}),
        live: 'idle',
        lastActiveAt: 1,
        unread: false,
        closed: false,
        running: [],
        runningTotal: 0,
        finished: [],
        finishedTotal: 0,
        failedTotal: 0
      })

      expect(botChatPlace(makeChat(`Place ${index}`))).toBe(`Place ${index}`)
      // New connectors with no name show nothing extra; Slack/GitHub/Linear keep their service fallback.
      const fallback = botChatPlace(makeChat(undefined))
      if (source === 'slack' || source === 'github' || source === 'linear') {
        expect(fallback).not.toBeNull()
      } else {
        expect(fallback).toBeNull()
      }

      // Wire schema preserves all connector origins without salvaging to 'side'.
      const parsed = BotChatTreeReadSchema.parse({
        chats: [makeChat(`Place ${index}`)],
        workspaceChats: {}
      })
      expect(parsed.chats[0]?.origin).toBe(source)
    }
  })

  it('backfills place lazily on an old link with no place, and never overwrites an existing place', async () => {
    const key: ConversationKey = { source: 'lark', externalId: 'cli_app:omt_old' }
    const { store } = makeStore([
      {
        ...key,
        sessionId: 'sess-old-lark',
        agent: 'claude',
        paneKey: chatPaneKey('sess-old-lark'),
        bot: { kind: 'bot', botId: BOT_ID },
        title: 'Old thread',
        createdAt: 1_000
      }
    ])
    const onLinked = vi.fn()
    const namePlace = vi.fn<ConversationPlaceNamer>(async () => 'Platform Infra')
    const controller = new AbortController()

    await nameLinkedPlace(
      { store, namePlace, onLinked },
      key,
      BOT_ID,
      { kind: 'channel', id: 'oc_group_1' },
      controller.signal
    )
    expect(findLink(store, key)?.link.place).toBe('Platform Infra')
    expect(onLinked).toHaveBeenCalledTimes(1)
    expect(namePlace).toHaveBeenCalledTimes(1)

    // Second call sees existing link.place and skips lookup completely.
    await nameLinkedPlace(
      { store, namePlace, onLinked },
      key,
      BOT_ID,
      { kind: 'channel', id: 'oc_group_1' },
      controller.signal
    )
    expect(namePlace).toHaveBeenCalledTimes(1)
    expect(onLinked).toHaveBeenCalledTimes(1)
  })
})

describe('async place lookup adds zero delay before acceptance', () => {
  it('accepts a connector start while namePlace is still pending, then writes link.place when it settles', async () => {
    const { store } = makeStore([])
    const db = new OrchestrationDb(':memory:')
    cleanups.push(() => db.close())

    let resolvePlace!: (value: string | null) => void
    const pendingPlace = new Promise<string | null>((resolve) => {
      resolvePlace = resolve
    })
    const onLinked = vi.fn()
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      onLinked,
      namePlace: () => pendingPlace
    })
    cleanups.push(() => seam.dispose('connectors_disabled'))

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationChat stub for deliverToChat acceptance.
    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      send: async (
        _caller: unknown,
        req: { envelope: { sessionId: string; clientOperationId: string } }
      ) => ({
        ok: true as const,
        value: {
          sessionId: req.envelope.sessionId,
          submission: {
            clientMessageId: req.envelope.clientOperationId,
            payloadFingerprint: req.envelope.clientOperationId,
            fence: 1,
            dispatchState: 'accepted' as const,
            providerItemId: null,
            reason: null,
            submittedAt: 1_700_000_000_000,
            resolvedAt: 1_700_000_000_000
          }
        }
      }),
      conversation: async () => ({ ok: true as const, value: { snapshot: { queuedMessages: [] } } })
    } as unknown as ConversationChat
    const chatHost: ConversationChatHost = {
      current: () => chat,
      ensure: async () => chat,
      onChanged: () => () => {}
    }
    const bots: ConversationBots = {
      refusal: () => null,
      open: async () => ({
        worktreeId: WORKTREE_ID,
        sessionId: 'sess-lark-async',
        agent: 'claude',
        bot: { kind: 'bot', botId: BOT_ID }
      }),
      workLinks: async () => []
    }
    const host: ExternalConversationHost = { chat: chatHost, bots }
    const key: ConversationKey = { source: 'lark', externalId: 'cli_app:omt_new' }

    // Acceptance resolves immediately even though `pendingPlace` has NOT resolved yet.
    const started = await seam.start(host, key, 'msg_1', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_ID },
      prompt: 'Deploy progress',
      asker: {
        userId: 'ou_1',
        role: 'owner',
        text: 'Deploy progress',
        place: { kind: 'channel', id: 'oc_group_1' },
        context: []
      }
    })
    expect(started.initial).toEqual({ outcome: 'accepted' })
    expect(findLink(store, key)?.link.place).toBeUndefined()
    const callsBeforePlace = onLinked.mock.calls.length
    expect(callsBeforePlace).toBeGreaterThanOrEqual(1)

    // Once the background lookup finishes, link.place is written and the UI is notified.
    resolvePlace('Platform Infra')
    await vi.waitFor(() => {
      expect(findLink(store, key)?.link.place).toBe('Platform Infra')
    })
    expect(onLinked).toHaveBeenCalledTimes(callsBeforePlace + 1)
  })
})
