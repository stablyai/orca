// Perf contracts for:
// - STA-32673 (#76593): opening Home fanned out one bots.items.owner.list RPC per waiting bot before Activity or Bots was opened.
// - STA-32722 (#77719): returning to Feed dropped cached past-cap bot items, so every revisit to Bots re-fetched N-3 bots.
// Reverting either fix fails the exact RPC ceiling at N=10 and 10N=100 waiting bots.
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
import { retainHostEventRouter } from '../query/host-event-router'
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

function makeBotItems(botId: string, count: number, generation = 1): BotItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    uid: generation === 1 ? `${botId}-item-${idx}` : `${botId}-item-${idx}-g${generation}`,
    number: idx + 1,
    owner: { botId, name: `Bot ${botId}` },
    title: `Item ${idx} for ${botId}`,
    description: null,
    doneMeans: null,
    status: 'needs_you',
    chat: { id: `chat-${botId}`, kind: 'home', title: null },
    madeBy: null,
    question: { eventId: `e${idx + 1}`, text: `Question ${idx} from ${botId} (g${generation})` },
    closeNote: null,
    wait: null,
    links: [],
    version: generation,
    lastEventId: `e${idx + 1}`,
    othersLastEventId: `e${idx + 1}`,
    snoozedUntil: null,
    lastActivityAt: NOW - idx * 1000,
    createdAt: NOW - 60_000,
    updatedAt: NOW - idx * 1000,
    closedAt: null
  }))
}

function wireBotItemsResponses(
  client: FakeRpcClient,
  itemsPerBot: number | ((botId: string) => { count: number; generation: number }) = 2
): void {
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
      const spec =
        typeof itemsPerBot === 'function'
          ? itemsPerBot(botId)
          : { count: itemsPerBot, generation: 1 }
      pending?.resolve(
        rpcSuccess(`rpc-${client.requests.length}`, {
          items: makeBotItems(botId, spec.count, spec.generation),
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

function createFeedAsksHarness(
  queryClient: QueryClient,
  client: FakeRpcClient,
  initialBots: HomeBotRow[]
) {
  const clients = [{ hostId: 'host-1', client }]
  let latest: ReturnType<typeof useFeedAsks> | null = null
  let view: ReactTestRenderer | null = null
  let bots = initialBots

  function Probe(props: { readAll: boolean; rows: HomeBotRow[] }) {
    latest = useFeedAsks({
      agents: [],
      bots: props.rows,
      clients,
      active: true,
      now: NOW,
      ...(props.readAll ? { maxItemBots: null } : {})
    })
    return null
  }

  return {
    get latest() {
      return latest
    },
    render(readAll: boolean, nextBots?: HomeBotRow[]) {
      if (nextBots) {
        bots = nextBots
      }
      const tree = createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(Probe, { readAll, rows: bots })
      )
      act(() => {
        if (view) {
          view.update(tree)
        } else {
          view = create(tree)
        }
      })
    },
    cleanup() {
      if (view) {
        act(() => {
          view?.unmount()
        })
      }
      queryClient.clear()
    }
  }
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
          expect(state.latest?.unfetchedItemsByBot.size).toBe(expected.unfetchedBots)
          expect(state.latest?.unfetchedItemsByBot.get('host-1\nbot:bot-0')).toBeUndefined()
          expect(state.latest?.unfetchedItemsByBot.get('host-1\nbot:bot-3')).toBe(2)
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
      expect(botsTabLatest.unfetchedItemsByBot.size).toBe(0)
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

  it('reuses cached past-cap bot items across Bots <-> Feed revisits at N=10 and 10N=100 without re-fetching', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
    vi.setSystemTime(NOW)
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false } }
          })
          const client = createFakeRpcClient()
          wireBotItemsResponses(client, 1)
          io.spy('rpc', client, 'sendRequest')
          const harness = createFeedAsksHarness(queryClient, client, makeWaitingBotRows(size, 1))

          // Initial Feed mount reads 3 bots; first visit to Bots reads the remaining size - 3.
          harness.render(false)
          await flushPending(() => harness.latest?.asks.length === 3)
          harness.render(true)
          await flushPending(
            () => harness.latest?.asks.length === size && harness.latest.unfetchedAsks === 0
          )
          return harness
        },
        async (harness, size) => {
          // Two full Bots -> Feed -> Bots round trips within the cache freshness window.
          for (let visit = 0; visit < 2; visit += 1) {
            harness.render(false)
            await act(async () => {
              await vi.advanceTimersByTimeAsync(5_000)
            })
            expect(harness.latest?.asks).toHaveLength(3)

            harness.render(true)
            await flushPending(
              () => harness.latest?.asks.length === size && harness.latest.unfetchedAsks === 0
            )
            expect(harness.latest?.asks).toHaveLength(size)
            expect(harness.latest?.unfetchedAsks).toBe(0)
          }
        },
        {
          n: 10,
          ceiling: { fs: 0, rpc: 0, sql: 0 },
          io,
          cleanup: (harness) => harness.cleanup()
        }
      )
    } finally {
      io.restore()
    }
  })

  it('re-reads only the bot named by botsChanged on revisit to Bots without fetching on Feed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
    vi.setSystemTime(NOW)
    const io = countIo()
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })
    const client = createFakeRpcClient()
    const generations = new Map<string, number>()
    wireBotItemsResponses(client, (botId) => ({
      count: 2,
      generation: generations.get(botId) ?? 1
    }))
    const router = retainHostEventRouter(queryClient, 'host-1', client)
    client.streams[0]?.emit({ type: 'ready', subscriptionId: 'sub-1' })
    io.spy('rpc', client, 'sendRequest')
    const harness = createFeedAsksHarness(queryClient, client, makeWaitingBotRows(10, 2))

    try {
      harness.render(true)
      await flushPending(
        () => harness.latest?.asks.length === 20 && harness.latest.unfetchedAsks === 0
      )
      harness.render(false)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })

      const beforeSignal = io.read()
      generations.set('bot-5', 2)
      await act(async () => {
        client.streams[0]?.emit({ type: 'botsChanged', botIds: ['bot-5'], kinds: ['items'] })
        await vi.advanceTimersByTimeAsync(4_000)
      })
      expect(io.delta(beforeSignal)).toEqual({ fs: 0, rpc: 0, sql: 0 })

      harness.render(true)
      await flushPending(
        () =>
          harness.latest?.asks.some(
            (ask) => ask.kind === 'item' && ask.item.uid === 'bot-5-item-0-g2'
          ) ?? false
      )
      expect(io.delta(beforeSignal)).toEqual({ fs: 0, rpc: 1, sql: 0 })
    } finally {
      router.release()
      harness.cleanup()
      io.restore()
    }
  })

  it('drops obsolete cached counts so a relayed count recurrence (2 -> 3 -> 2) fetches fresh items on revisit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
    vi.setSystemTime(NOW)
    const io = countIo()
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })
    const client = createFakeRpcClient()
    const generations = new Map<string, number>()
    const counts = new Map<string, number>()
    wireBotItemsResponses(client, (botId) => ({
      count: counts.get(botId) ?? 2,
      generation: generations.get(botId) ?? 1
    }))
    io.spy('rpc', client, 'sendRequest')
    const initialBots = makeWaitingBotRows(10, 2)
    const harness = createFeedAsksHarness(queryClient, client, initialBots)

    try {
      harness.render(true)
      await flushPending(
        () => harness.latest?.asks.length === 20 && harness.latest.unfetchedAsks === 0
      )
      harness.render(false)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })

      const beforeRecur = io.read()
      harness.render(
        false,
        initialBots.map((row) =>
          row.kind === 'bot' && row.bot.id === 'bot-7' ? { ...row, itemsNeedingYou: 3 } : row
        )
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      generations.set('bot-7', 2)
      counts.set('bot-7', 2)
      harness.render(false, initialBots)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(io.delta(beforeRecur)).toEqual({ fs: 0, rpc: 0, sql: 0 })

      harness.render(true)
      await flushPending(
        () =>
          harness.latest?.asks.some(
            (ask) => ask.kind === 'item' && ask.item.uid === 'bot-7-item-0-g2'
          ) ?? false
      )
      expect(io.delta(beforeRecur)).toEqual({ fs: 0, rpc: 1, sql: 0 })
    } finally {
      harness.cleanup()
      io.restore()
    }
  })
})
