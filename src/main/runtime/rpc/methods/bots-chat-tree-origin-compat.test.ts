import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import type { BotChatHostTree } from '../../../../shared/bots/bot-chat-tree-model'
import type {
  ConnectorSource,
  ExternalConversationLink
} from '../../../../shared/connectors/external-conversation-link'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type * as ChatSearchHost from '../../../bots/bot-chat-search-host'
import { buildBotChatBase } from '../../../bots/bot-chat-tree-base'
import type * as ChatTreeHost from '../../../bots/bot-chat-tree-host'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import type { AgentSessionRecordReader } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { RpcContext } from '../core'
import { BOT_CHAT_TREE_METHODS } from './bots-chat-tree'

const BOT = makeTestBot({ id: 'bot-origin-compat', folderWorkspaceId: 'folder-origin-compat' })
const SOURCES: readonly ConnectorSource[] = [
  'slack',
  'linear',
  'github',
  'discord',
  'telegram',
  'lark',
  'imessage'
]

function buildParts(): ChatTreeHost.BotChatTreeParts {
  const workspaceId = folderWorkspaceKey(BOT.folderWorkspaceId)
  const links: ExternalConversationLink[] = SOURCES.map((source, index) => ({
    source,
    externalId: `ext-${source}`,
    sessionId: `sess-${source}`,
    agent: 'claude' as const,
    paneKey: chatPaneKey(`sess-${source}`),
    bot: { kind: 'bot' as const, botId: BOT.id },
    title: `Release thread ${source}`,
    createdAt: 1_000 + index
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AgentSessionConversationView rows covering fields read by buildBotChatBase.
  const records = links.map((link) => ({
    sessionId: link.sessionId,
    provider: 'claude',
    title: link.title ?? '',
    location: { kind: 'folder', workspaceId },
    createdAt: link.createdAt,
    updatedAt: link.createdAt,
    lastActivityAt: link.createdAt,
    messageCount: 1,
    lastAsked: 'status'
  })) as unknown as AgentSessionConversationView[]
  const byId = new Map(records.map((record) => [record.sessionId, record]))
  const store: AgentSessionRecordReader = {
    getRecord: (id) => byId.get(id) ?? null,
    listRecords: () => records
  }
  const db = new OrchestrationDb(':memory:')
  try {
    const base = buildBotChatBase(
      { db, backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null } },
      store,
      { bot: BOT, workspaceId, links, automationById: new Map(), runs: [] },
      records
    )
    const tree: BotChatHostTree = {
      chats: [...base.chats.values()].map((chat) => ({
        chatId: chat.chatId,
        title: chat.title,
        origin: chat.origin,
        ...(chat.originLabel ? { originLabel: chat.originLabel } : {}),
        ...(chat.whoseHome ? { whoseHome: chat.whoseHome } : {}),
        live: 'idle',
        lastActiveAt: chat.lastActiveAt,
        unread: false,
        closed: chat.closed,
        running: [],
        runningTotal: 0,
        finished: [],
        finishedTotal: 0,
        failedTotal: 0
      })),
      workspaceChats: {}
    }
    return { handedWorkspaces: new Set(), tree, placed: [], workerChats: [], rootOf: base.rootOf }
  } finally {
    db.close()
  }
}

const PARTS = vi.hoisted((): { current: ChatTreeHost.BotChatTreeParts | null } => ({
  current: null
}))

vi.mock('../../../bots/bot-chat-tree-host', async (actual) => ({
  ...(await actual<typeof ChatTreeHost>()),
  readSharedBotChatTreeParts: async () => PARTS.current!
}))

vi.mock('../../../bots/bot-chat-search-host', async (actual) => ({
  ...(await actual<typeof ChatSearchHost>()),
  runtimeBotChatSearchHost: () => ({
    bots: () => [BOT],
    treeParts: async () => PARTS.current!,
    contentMatches: async () => [],
    dispatchWorkers: async () => []
  })
}))

const chatTreeMethod = BOT_CHAT_TREE_METHODS.find((method) => method.name === 'bots.chatTree')!
const searchMethod = BOT_CHAT_TREE_METHODS.find((method) => method.name === 'bots.chats.search')!

function makeContext(
  client: Pick<RpcContext, 'clientKind' | 'clientCapabilities'>,
  readPlacements: () => Promise<
    NonNullable<(typeof BOT)['workspaceChatPlacements']>
  > = async () => []
): Parameters<typeof chatTreeMethod.handler>[1] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only bots and client capability fields.
  return {
    ...client,
    runtime: {
      bots: {
        assertEnabled: () => {},
        list: () => [BOT],
        chatPlacements: { read: readPlacements }
      }
    }
  } as unknown as Parameters<typeof chatTreeMethod.handler>[1]
}

function originsByChatId(result: unknown): Record<string, string> {
  if (
    !result ||
    typeof result !== 'object' ||
    !('chats' in result) ||
    !Array.isArray(result.chats)
  ) {
    throw new Error('Expected RPC result with a chats array')
  }
  return Object.fromEntries(
    result.chats.map((chat: { chatId: string; origin: string }) => [chat.chatId, chat.origin])
  )
}

describe('connector chat origins for clients with and without capability', () => {
  const legacyExpected = {
    'sess-slack': 'slack',
    'sess-linear': 'linear',
    'sess-github': 'github',
    'sess-discord': 'side',
    'sess-telegram': 'side',
    'sess-lark': 'side',
    'sess-imessage': 'side'
  }
  const currentExpected = {
    'sess-slack': 'slack',
    'sess-linear': 'linear',
    'sess-github': 'github',
    'sess-discord': 'discord',
    'sess-telegram': 'telegram',
    'sess-lark': 'lark',
    'sess-imessage': 'imessage'
  }

  it('downgrades new connector origins to side for older clients on both bots.chatTree and bots.chats.search', async () => {
    PARTS.current = buildParts()
    const older = makeContext({ clientKind: 'runtime', clientCapabilities: [] })

    const tree = await chatTreeMethod.handler({ botId: BOT.id }, older)
    const search = await searchMethod.handler({ botId: BOT.id, query: 'Release thread' }, older)

    expect(originsByChatId(tree)).toEqual(legacyExpected)
    expect(originsByChatId(search)).toEqual(legacyExpected)
  })

  it('sends new connector origins to capable clients and in-process callers on both methods', async () => {
    PARTS.current = buildParts()
    const clients = [
      makeContext({
        clientKind: 'runtime',
        clientCapabilities: [...DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES]
      }),
      makeContext({
        clientKind: 'runtime',
        clientCapabilities: remoteRuntimeClientCapabilities()
      }),
      makeContext({
        clientKind: 'mobile',
        clientCapabilities: remoteRuntimeClientCapabilities()
      }),
      makeContext({
        clientKind: 'runtime',
        clientCapabilities: [...WEB_RUNTIME_CLIENT_CAPABILITIES]
      }),
      makeContext({})
    ]

    expect(remoteRuntimeClientCapabilities()).toContain(BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY)
    for (const context of clients) {
      const tree = await chatTreeMethod.handler({ botId: BOT.id }, context)
      const search = await searchMethod.handler({ botId: BOT.id, query: 'Release thread' }, context)
      expect(originsByChatId(tree)).toEqual(currentExpected)
      expect(originsByChatId(search)).toEqual(currentExpected)
    }
  })

  it('returns automatic grouping with a diagnostic when placement state is unreadable', async () => {
    PARTS.current = buildParts()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const tree = await chatTreeMethod.handler(
        { botId: BOT.id },
        makeContext({}, async () => {
          throw new Error('invalid sidecar')
        })
      )
      expect(tree.diagnostic).toBe('workspace_chat_placements_unreadable')
      expect(originsByChatId(tree)).toEqual(currentExpected)
      expect(tree.workspaceChats).toEqual({})
    } finally {
      log.mockRestore()
    }
  })
})
