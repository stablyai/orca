// Perf contract for STA-32673 (introduced by #76593): opening Home fanned out one
// bots.items.owner.list RPC per waiting bot before Activity or Bots was opened.
// Reverting the Feed cap fails the exact RPC ceiling at N=10 and 10N=100 waiting bots.
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotItem } from '../../../src/shared/bots/bot-items'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { countIo, expectIoAtScale } from '../../../src/shared/testing/operation-count.test-support'
import { useActivityBotCount, useActivityBotItems } from '../activity/use-activity-bot-items'
import type { PhoneBot } from '../bots/host-bots-operations'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { HomeBotRow } from './bots/home-bot-row-views'
import { useFeedAsks } from './use-feed-asks'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => true }) },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 }
}))

vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? ''
}))

const NOW = Date.UTC(2026, 3, 1, 12, 0, 0)

function makePhoneBot(id: string): PhoneBot {
  return {
    id,
    name: `Bot ${id}`,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    avatar: null,
    avatarColor: undefined,
    avatarOutfit: undefined,
    paused: false,
    agent: 'claude',
    permissionMode: undefined,
    launch: undefined,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    slackApps: undefined,
    linear: null,
    linearWorkspaces: undefined,
    github: null,
    google: undefined,
    lookAround: undefined,
    tidyUp: undefined,
    skillProjects: undefined,
    itemsStale: undefined,
    cancelledWaits: undefined,
    chatSessionId: null,
    chatStartedAt: undefined,
    offerAnswers: undefined,
    acceptedOffers: undefined,
    shareViewer: undefined,
    sharedFrom: undefined,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeWaitingBotRows(count: number, itemsPerBot = 2): HomeBotRow[] {
  return Array.from({ length: count }, (_, index) => {
    const id = `bot-${index}`
    return {
      kind: 'bot' as const,
      key: `host-1\nbot:${id}`,
      placeKey: 'host-1',
      computerKey: 'host-1',
      pairedHostId: 'host-1',
      executionHost: LOCAL_EXECUTION_HOST_ID,
      hostLabel: 'Mac',
      title: `Bot ${index}`,
      bot: makePhoneBot(id),
      dot: 'active' as const,
      line: null,
      asking: true,
      itemsNeedingYou: itemsPerBot,
      accessRequests: [],
      preview: `${itemsPerBot} items`,
      age: '1m',
      unread: false,
      needsYou: itemsPerBot,
      activityAt: NOW - index * 1000
    }
  })
}

function makeBotItems(botId: string, count: number): BotItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    uid: `${botId}-item-${idx}`,
    number: idx + 1,
    owner: { botId, name: `Bot ${botId}` },
    title: `Item ${idx} for ${botId}`,
    description: null,
    doneMeans: null,
    status: 'needs_you',
    chat: { id: `chat-${botId}`, kind: 'home', title: null },
    madeBy: null,
    question: { eventId: `e${idx + 1}`, text: `Question ${idx} from ${botId}` },
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: `e${idx + 1}`,
    othersLastEventId: `e${idx + 1}`,
    snoozedUntil: null,
    lastActivityAt: NOW - idx * 1000,
    createdAt: NOW - 60_000,
    updatedAt: NOW - idx * 1000,
    closedAt: null
  }))
}

function wireBotItemsResponses(client: FakeRpcClient, itemsPerBot = 2): void {
  const baseRequest = client.sendRequest.bind(client)
  client.sendRequest = (method, params, options) => {
    const promise = baseRequest(method, params, options)
    const pending = client.requests.at(-1)
    if (
      method === 'bots.items.owner.list' &&
      params &&
      typeof params === 'object' &&
      'botId' in params
    ) {
      const botId = String(params.botId)
      pending?.resolve(
        rpcSuccess(`rpc-${client.requests.length}`, {
          items: makeBotItems(botId, itemsPerBot),
          counts: {},
          seenEventId: 'e0'
        })
      )
    } else {
      pending?.resolve(rpcSuccess(`rpc-${client.requests.length}`, {}))
    }
    return promise
  }
}

async function flushPending(isDone?: () => boolean): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    if (isDone?.()) {
      return
    }
  }
}

const EXPECTED_AT_SCALE: Record<
  number,
  { unfetchedAsks: number; unfetchedBots: number; askingBots: number; totalCount: number }
> = {
  10: { unfetchedAsks: 14, unfetchedBots: 7, askingBots: 10, totalCount: 20 },
  100: { unfetchedAsks: 194, unfetchedBots: 97, askingBots: 100, totalCount: 200 }
}

const EXPECTED_CLEARED_AT_SCALE: Record<
  number,
  {
    unfetchedAsks: number
    unfetchedBots: number
    askingBots: number
    totalCount: number
    clearedLast: string
  }
> = {
  10: { unfetchedAsks: 5, unfetchedBots: 5, askingBots: 8, totalCount: 8, clearedLast: 'bot-9' },
  100: {
    unfetchedAsks: 95,
    unfetchedBots: 95,
    askingBots: 98,
    totalCount: 98,
    clearedLast: 'bot-99'
  }
}

type HomeProbeState = {
  queryClient: QueryClient
  latest: ReturnType<typeof useFeedAsks> | null
  activityCount: number
  view: ReactTestRenderer | null
  HomeProbe: () => null
}

describe('Home feed bot items operation-count contract (STA-32673 / #76593)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('bounds Feed bot item-list RPCs to 3 at N=10 and 10N=100 waiting bots while Activity and Bots tab still read all', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => {
          const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: Infinity } }
          })
          const client = createFakeRpcClient()
          wireBotItemsResponses(client, 2)
          const bots = makeWaitingBotRows(size, 2)
          io.spy('rpc', client, 'sendRequest')
          const state: HomeProbeState = {
            queryClient,
            latest: null,
            activityCount: 0,
            view: null,
            HomeProbe() {
              const clients = [{ hostId: 'host-1', client }]
              state.latest = useFeedAsks({ agents: [], bots, clients, active: true, now: NOW })
              state.activityCount = useActivityBotCount(bots, clients, true, NOW)
              return null
            }
          }
          return state
        },
        async (state, size) => {
          act(() => {
            state.view = create(
              createElement(
                QueryClientProvider,
                { client: state.queryClient },
                createElement(state.HomeProbe)
              )
            )
          })
          await flushPending(() => state.latest !== null && !state.latest.loading)
          const expected = EXPECTED_AT_SCALE[size]!
          expect(state.latest?.loading).toBe(false)
          expect(state.latest?.asks).toHaveLength(6)
          expect(state.latest?.unfetchedAsks).toBe(expected.unfetchedAsks)
          expect(state.latest?.unfetchedBots).toBe(expected.unfetchedBots)
          expect(state.latest?.askingBotIds.size).toBe(expected.askingBots)
          expect(state.activityCount).toBe(expected.totalCount)
        },
        {
          n: 10,
          ceiling: { fs: 0, rpc: 3, sql: 0 },
          io,
          cleanup: (state) => {
            if (state.view) {
              act(() => {
                state.view?.unmount()
              })
            }
            state.queryClient.clear()
          }
        }
      )

      // Opening Bots (maxItemBots: null) or Activity (uncapped useActivityBotItems) reads every waiting bot.
      const fullQueryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } }
      })
      const fullClient = createFakeRpcClient()
      wireBotItemsResponses(fullClient, 1)
      const twentyBots = makeWaitingBotRows(20, 1)
      io.spy('rpc', fullClient, 'sendRequest')
      const beforeFull = io.read()
      let botsTabLatest!: ReturnType<typeof useFeedAsks>
      let activityLatest!: ReturnType<typeof useActivityBotItems>

      function FullReadsProbe() {
        const clients = [{ hostId: 'host-1', client: fullClient }]
        botsTabLatest = useFeedAsks({
          agents: [],
          bots: twentyBots,
          clients,
          active: true,
          now: NOW,
          maxItemBots: null
        })
        activityLatest = useActivityBotItems(twentyBots, clients, true, null)
        return null
      }

      let fullView!: ReactTestRenderer
      act(() => {
        fullView = create(
          createElement(
            QueryClientProvider,
            { client: fullQueryClient },
            createElement(FullReadsProbe)
          )
        )
      })
      await flushPending(() => !botsTabLatest.loading && !activityLatest.pending)
      // Shared query keys: both uncapped readers together issue 20 RPCs, not 40.
      expect(io.delta(beforeFull)).toEqual({ fs: 0, rpc: 20, sql: 0 })
      expect(botsTabLatest.asks).toHaveLength(20)
      expect(botsTabLatest.unfetchedAsks).toBe(0)
      expect(activityLatest.itemsByBot.size).toBe(20)
      act(() => {
        fullView.unmount()
      })
      fullQueryClient.clear()
    } finally {
      io.restore()
    }
  })

  it('keeps cleared bots out of the 3 Feed slots and drops cleared past-cap bots at N=10 and 10N=100 without extra RPCs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => {
          const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: Infinity } }
          })
          const client = createFakeRpcClient()
          wireBotItemsResponses(client, 1)
          const bots = makeWaitingBotRows(size, 1).map((row, index) =>
            row.kind === 'bot' && (index === 0 || index === size - 1)
              ? {
                  ...row,
                  bot: {
                    ...row.bot,
                    itemActivityMarks: { [`${row.bot.id}-item-0`]: { cleared: 1 } }
                  }
                }
              : row
          )
          io.spy('rpc', client, 'sendRequest')
          const state: HomeProbeState = {
            queryClient,
            latest: null,
            activityCount: 0,
            view: null,
            HomeProbe() {
              const clients = [{ hostId: 'host-1', client }]
              state.latest = useFeedAsks({ agents: [], bots, clients, active: true, now: NOW })
              state.activityCount = useActivityBotCount(bots, clients, true, NOW)
              return null
            }
          }
          return state
        },
        async (state, size) => {
          act(() => {
            state.view = create(
              createElement(
                QueryClientProvider,
                { client: state.queryClient },
                createElement(state.HomeProbe)
              )
            )
          })
          await flushPending(() => state.latest !== null && !state.latest.loading)
          const expected = EXPECTED_CLEARED_AT_SCALE[size]!
          expect(
            state.latest?.asks.map((ask) => (ask.kind === 'item' ? ask.bot.bot.id : ''))
          ).toEqual(['bot-1', 'bot-2', 'bot-3'])
          expect(state.latest?.unfetchedAsks).toBe(expected.unfetchedAsks)
          expect(state.latest?.unfetchedBots).toBe(expected.unfetchedBots)
          expect(state.latest?.askingBotIds.has('bot-0')).toBe(false)
          expect(state.latest?.askingBotIds.has(expected.clearedLast)).toBe(false)
          expect(state.latest?.askingBotIds.size).toBe(expected.askingBots)
          expect(state.activityCount).toBe(expected.totalCount)
        },
        {
          n: 10,
          // 2 cleared bots (shared with useActivityBotCount) + 3 uncleared bots = 5 RPCs at both 10 and 100.
          ceiling: { fs: 0, rpc: 5, sql: 0 },
          io,
          cleanup: (state) => {
            if (state.view) {
              act(() => {
                state.view?.unmount()
              })
            }
            state.queryClient.clear()
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})
