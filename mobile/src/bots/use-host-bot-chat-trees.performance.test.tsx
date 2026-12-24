// Guards STA-33045: agentListChanged on the paired host must not re-read every expanded bot's
// chat tree when unrelated workspace agents or a single bot change.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { countIo, expectIoAtScale } from '../../../src/shared/testing/operation-count.test-support'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  BOT_CHAT_TREE_READ_GAP_MS,
  hostBotTreeKey,
  type HostBotChatTrees
} from './bot-chat-tree-reads'
import { hostBotFoldKey } from './host-bot-fold-key'
import type { HostBotListing } from './host-bot-listing'
import { useHostBotChatTrees } from './use-host-bot-chat-trees'

vi.mock('../transport/connection/client-context', () => {
  const context = {
    getAllClients: () => [],
    subscribeAllHosts: () => () => {}
  }
  return { useRpcClientContext: () => context }
})

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

function makeListing(count: number): HostBotListing {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useHostBotChatTrees reads only hostId, kind, offline, and bot id/folderWorkspaceId/paused.
  return {
    kind: 'listed',
    hostId: LOCAL_EXECUTION_HOST_ID,
    bots: Array.from({ length: count }, (_, index) => ({
      id: `bot-${index}`,
      folderWorkspaceId: `home-bot-${index}`,
      paused: false
    }))
  } as unknown as HostBotListing
}

function makeChatTree(botId: string, unread: boolean) {
  return {
    chats: [
      {
        chatId: `chat-${botId}`,
        title: 'Home Chat',
        origin: 'home' as const,
        live: 'idle' as const,
        lastActiveAt: 1000,
        unread,
        closed: false,
        running: [],
        runningTotal: 0,
        finished: [],
        finishedTotal: 0,
        failedTotal: 0
      }
    ],
    workspaceChats: {}
  }
}

function wireChatTreeResponses(
  client: FakeRpcClient,
  unreadByBot: ReadonlyMap<string, boolean>,
  requestedBotIds: string[]
): void {
  const baseRequest = client.sendRequest.bind(client)
  client.sendRequest = (method, params, options) => {
    const promise = baseRequest(method, params, options)
    const pending = client.requests.at(-1)
    if (method === 'bots.chatTree') {
      const botId =
        typeof params === 'object' && params !== null && 'botId' in params
          ? String(params.botId)
          : ''
      requestedBotIds.push(botId)
      pending?.resolve(
        rpcSuccess(
          `rpc-${client.requests.length}`,
          makeChatTree(botId, unreadByBot.get(botId) ?? false)
        )
      )
    } else {
      pending?.resolve(rpcSuccess(`rpc-${client.requests.length}`, {}))
    }
    return promise
  }
}

async function flush(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

async function mountExpandedBots(size: number) {
  const client = createFakeRpcClient()
  const unreadByBot = new Map(Array.from({ length: size }, (_, i) => [`bot-${i}`, true]))
  const requestedBotIds: string[] = []
  wireChatTreeResponses(client, unreadByBot, requestedBotIds)

  const listings = [makeListing(size)]
  const opens = new Set(
    Array.from({ length: size }, (_, i) => hostBotFoldKey(LOCAL_EXECUTION_HOST_ID, `home-bot-${i}`))
  )
  let latestTrees: HostBotChatTrees = new Map()

  function Probe() {
    latestTrees = useHostBotChatTrees({
      client,
      hostCapabilities: [],
      listings,
      opens,
      pausedOpen: false
    })
    return null
  }

  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(createElement(Probe))
  })
  await flush()

  const stream = client.streams.find((entry) => entry.method === 'runtime.clientEvents.subscribe')
  expect(stream).toBeDefined()
  await act(async () => {
    stream!.emit({ type: 'ready' })
    await vi.advanceTimersByTimeAsync(BOT_CHAT_TREE_READ_GAP_MS + 10)
  })

  expect(requestedBotIds).toHaveLength(size)
  requestedBotIds.length = 0

  return {
    client,
    stream: stream!,
    unreadByBot,
    requestedBotIds,
    getTrees: () => latestTrees,
    unmount: (): void => {
      act(() => {
        renderer.unmount()
      })
    }
  }
}

describe('expanded phone bots agentListChanged operation-count contract (STA-33045)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('issues zero bots.chatTree RPCs for unrelated workspace agent activity at N and 10N expanded bots', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] })
    vi.setSystemTime(10_000)
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const mounted = await mountExpandedBots(size)
          io.spy('rpc', mounted.client, 'sendRequest')
          return mounted
        },
        async ({ stream, requestedBotIds }) => {
          await act(async () => {
            stream.emit({ type: 'agentListChanged', botIds: [] })
            await vi.advanceTimersByTimeAsync(BOT_CHAT_TREE_READ_GAP_MS + 10)
          })
          expect(requestedBotIds).toEqual([])
        },
        {
          n: 5,
          ceiling: { fs: 0, rpc: 0, sql: 0 },
          io,
          cleanup: ({ unmount }) => unmount()
        }
      )
    } finally {
      io.restore()
    }
  })

  it('issues exactly one bots.chatTree RPC for the single affected bot at N and 10N expanded bots and updates its unread mark', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] })
    vi.setSystemTime(10_000)
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const mounted = await mountExpandedBots(size)
          io.spy('rpc', mounted.client, 'sendRequest')
          return mounted
        },
        async ({ stream, unreadByBot, requestedBotIds, getTrees }) => {
          unreadByBot.set('bot-0', false)
          await act(async () => {
            stream.emit({ type: 'agentListChanged', botIds: ['bot-0'] })
            await vi.advanceTimersByTimeAsync(BOT_CHAT_TREE_READ_GAP_MS + 10)
          })
          expect(requestedBotIds).toEqual(['bot-0'])
          const tree = getTrees().get(hostBotTreeKey(LOCAL_EXECUTION_HOST_ID, 'bot-0'))
          expect(tree).not.toBe('loading')
          expect(tree && tree !== 'loading' ? tree.chats[0]?.unread : null).toBe(false)
        },
        {
          n: 5,
          ceiling: { fs: 0, rpc: 1, sql: 0 },
          io,
          cleanup: ({ unmount }) => unmount()
        }
      )
    } finally {
      io.restore()
    }
  })
})
