// Perf contract for STA-32776 (regression from #77764):
// - Sessions pull-to-refresh re-read bots.home and activity.botItems across every connected computer
//   and invalidated cached past-cap bot items.
// - Activity pull-to-refresh with a single computer picked reached unselected computers too.
// - Feed pull-to-refresh must still retry failed Feed bot item reads (#77764) and mark inactive
//   past-cap bot items stale (#77793) without fan-out past the 3-bot Feed cap.
// Reverting the Sessions/Activity refresh split fails the exact RPC ceilings below.
import { createElement, useRef } from 'react'
import { QueryClient, QueryClientProvider, useQueries } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOTS_GROUPS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../../src/shared/bot-runtime-capabilities'
import type { BotItem } from '../../../src/shared/bots/items/bot-items'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { countIo, expectIoAtScale } from '../../../src/shared/testing/operation-count.test-support'
import { useActivityBotItems } from '../activity/use-activity-bot-items'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import {
  HOST_LIST_TARGET,
  homeWorktreeCountsKey,
  NO_HOST_LIST_INPUT
} from '../host-screen/catalog/host-list-queries'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostObserverOptions } from '../query/host-query'
import type { HomeBotRow } from './bots/home-bot-row-views'
import { homeBotsQuery } from './bots/home-bots-query'
import { useFeedAsks } from './use-feed-asks'
import { useHomeAgentRefetch } from './use-home-agent-refetch'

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

function makeWaitingBotRows(count: number, hostId: string): HomeBotRow[] {
  return Array.from({ length: count }, (_, index) => {
    const id = `${hostId === 'host-1' ? '' : `${hostId}-`}bot-${index}`
    return {
      kind: 'bot' as const,
      key: `${hostId}\nbot:${id}`,
      placeKey: hostId,
      computerKey: hostId,
      pairedHostId: hostId,
      executionHost: LOCAL_EXECUTION_HOST_ID,
      hostLabel: hostId === 'host-1' ? 'Mac' : `Host ${hostId}`,
      title: `Bot ${index}`,
      bot: makePhoneBot(id),
      dot: 'active' as const,
      line: null,
      asking: true,
      itemsNeedingYou: 1,
      accessRequests: [],
      preview: '1 item',
      age: '1m',
      unread: false,
      needsYou: 1,
      activityAt: NOW - index * 1000
    }
  })
}

function makeBotItems(botId: string, generation: number): BotItem[] {
  return [
    {
      uid: generation === 1 ? `${botId}-item-0` : `${botId}-item-0-g${generation}`,
      number: 1,
      owner: { botId, name: `Bot ${botId}` },
      title: `Item 0 for ${botId}`,
      description: null,
      doneMeans: null,
      status: 'needs_you',
      chat: { id: `chat-${botId}`, kind: 'home', title: null },
      madeBy: null,
      question: { eventId: 'e1', text: `Question from ${botId} (g${generation})` },
      closeNote: null,
      wait: null,
      links: [],
      version: generation,
      lastEventId: 'e1',
      othersLastEventId: 'e1',
      snoozedUntil: null,
      lastActivityAt: NOW,
      createdAt: NOW - 60_000,
      updatedAt: NOW,
      closedAt: null
    }
  ]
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

async function runAndFlush(promise: Promise<unknown>): Promise<void> {
  let done = false
  void promise.finally(() => {
    done = true
  })
  await flushPending(() => done)
  await promise
}

function countMethods(client: FakeRpcClient, offset: number): Record<string, number> {
  return client.requests.slice(offset).reduce<Record<string, number>>((acc, req) => {
    acc[req.method] = (acc[req.method] ?? 0) + 1
    return acc
  }, {})
}

function createRefreshHarness(size: number, failOnceBots: Set<string>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const client1 = createFakeRpcClient({ getLastConnectedAt: () => NOW })
  const client2 = createFakeRpcClient({ getLastConnectedAt: () => NOW })
  const perHost = size / 2
  const bots1 = makeWaitingBotRows(perHost, 'host-1')
  const bots2 = makeWaitingBotRows(perHost, 'host-2')
  const allBots = [...bots1, ...bots2]
  let itemGeneration = 1

  const wireHost = (client: FakeRpcClient, hostBots: HomeBotRow[]) => {
    const baseRequest = client.sendRequest.bind(client)
    client.sendRequest = (method, params, options) => {
      const promise = baseRequest(method, params, options)
      const pending = client.requests.at(-1)
      const id = `rpc-${client.requests.length}`
      if (method === 'status.get') {
        pending?.resolve(
          rpcSuccess(id, {
            capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY, BOTS_GROUPS_RUNTIME_CAPABILITY],
            hostDescriptor: { installationId: 'inst' }
          })
        )
      } else if (method === 'bots.list') {
        pending?.resolve(
          rpcSuccess(id, {
            bots: hostBots.flatMap((row) => (row.kind === 'bot' ? [row.bot] : [])),
            botsEnabled: true,
            hideBotCreatedWorkspaces: false
          })
        )
      } else if (method === 'bots.groups.list') {
        pending?.resolve(rpcSuccess(id, { groups: [] }))
      } else if (method === 'bots.access.list') {
        pending?.resolve(rpcSuccess(id, { ok: true, value: [] }))
      } else if (
        method === 'bots.items.owner.list' &&
        params &&
        typeof params === 'object' &&
        'botId' in params
      ) {
        const botId = String(params.botId)
        pending?.resolve(
          failOnceBots.delete(botId)
            ? { id, ok: false, error: { code: 'E_TEMP', message: 'temporary failure' } }
            : rpcSuccess(id, {
                items: makeBotItems(botId, itemGeneration),
                counts: {},
                seenEventId: 'e0'
              })
        )
      } else {
        pending?.resolve(rpcSuccess(id, {}))
      }
      return promise
    }
  }
  wireHost(client1, bots1)
  wireHost(client2, bots2)

  const clients = [
    { hostId: 'host-1', client: client1 },
    { hostId: 'host-2', client: client2 }
  ]
  const probe: {
    refetch: ReturnType<typeof useHomeAgentRefetch> | null
    activityRefetch: (() => Promise<void>) | null
    feed: ReturnType<typeof useFeedAsks> | null
    homeBotsReady: boolean
  } = { refetch: null, activityRefetch: null, feed: null, homeBotsReady: false }

  function Probe(props: {
    readAll: boolean
    activityActive: boolean
    activityHost: string | null
  }) {
    const clientsRef = useRef(clients)
    probe.refetch = useHomeAgentRefetch(clientsRef)
    // Stand-in for homeWorktreeCountsQuery so Sessions/Activity agent refetches are observable.
    useQueries({
      queries: clients.map(({ hostId, client }) => ({
        queryKey: homeWorktreeCountsKey(hostId),
        queryFn: () => client.sendRequest('worktree.list', {})
      }))
    })
    const homeBots = useQueries({
      queries: clients.map(({ hostId, client }) =>
        hostObserverOptions(homeBotsQuery, client, hostId, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)
      )
    })
    probe.homeBotsReady = homeBots.every((result) => result.data !== undefined)
    probe.feed = useFeedAsks({
      agents: [],
      bots: allBots,
      clients,
      active: true,
      now: NOW,
      ...(props.readAll ? { maxItemBots: null } : {})
    })
    probe.activityRefetch = useActivityBotItems(
      allBots,
      clients,
      props.activityActive,
      props.activityHost
    ).refetch
    return null
  }

  let view: ReactTestRenderer | null = null
  return {
    client1,
    client2,
    probe,
    setGeneration: (next: number) => {
      itemGeneration = next
    },
    render(readAll: boolean, activityActive = false, activityHost: string | null = 'host-2') {
      const tree = createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(Probe, { readAll, activityActive, activityHost })
      )
      act(() => {
        view = view ? (view.update(tree), view) : create(tree)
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

describe('Home pull-to-refresh scoping perf contract (STA-32776 / #77764)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps Sessions refresh off bots.home/activity.botItems and keeps past-cap cache warm at N=10 and 10N=100', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
    vi.setSystemTime(NOW)
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          const h = createRefreshHarness(size, new Set())
          io.spy('rpc', h.client1, 'sendRequest')
          io.spy('rpc', h.client2, 'sendRequest')
          h.render(true)
          await flushPending(() => h.probe.homeBotsReady && h.probe.feed?.asks.length === size)
          h.render(false)
          await flushPending(() => h.probe.feed?.asks.length === 3)
          await act(async () => {
            await vi.advanceTimersByTimeAsync(2_000)
          })
          return h
        },
        async (h, size) => {
          await runAndFlush(h.probe.refetch!.refreshAgents())
          h.render(true)
          await flushPending(() => h.probe.feed?.asks.length === size)
        },
        // Exactly 2 agent stand-in reads (one per connected computer), 0 bots.home/activity.botItems reads.
        { n: 10, ceiling: { fs: 0, rpc: 2, sql: 0 }, io, cleanup: (h) => h.cleanup() }
      )
    } finally {
      io.restore()
    }
  })

  it('scopes Activity refresh to the picked computer (or all computers) while Feed still retries failed bot reads and stales past-cap items', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
    vi.setSystemTime(NOW)
    const h = createRefreshHarness(10, new Set(['bot-0']))
    try {
      h.render(true)
      await flushPending(() => h.probe.homeBotsReady && h.probe.feed?.asks.length === 9)
      h.render(false)
      await flushPending(() => h.probe.feed?.asks.length === 2)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })

      // 1. Sessions pull-to-refresh: no bots.home or activity.botItems refetches.
      const beforeSessions1 = h.client1.requests.length
      const beforeSessions2 = h.client2.requests.length
      await runAndFlush(h.probe.refetch!.refreshAgents())
      expect(countMethods(h.client1, beforeSessions1)).toEqual({ 'worktree.list': 1 })
      expect(countMethods(h.client2, beforeSessions2)).toEqual({ 'worktree.list': 1 })

      // 2. Activity pull-to-refresh scoped to host-2: 0 RPCs on unselected host-1.
      h.render(false, true, 'host-2')
      await flushPending(() => h.probe.feed !== null && !h.probe.feed.loading)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      const beforeAct1 = h.client1.requests.length
      const beforeAct2 = h.client2.requests.length
      await runAndFlush(
        Promise.all([h.probe.refetch!.refreshAgents('host-2'), h.probe.activityRefetch!()])
      )
      expect(countMethods(h.client1, beforeAct1)).toEqual({})
      expect(countMethods(h.client2, beforeAct2)).toEqual({
        'worktree.list': 1,
        'bots.list': 1,
        'bots.groups.list': 1,
        'bots.access.list': 1,
        'bots.items.owner.list': 5
      })
      h.render(false, false, 'host-2')

      // 3. Feed pull-to-refresh: retries failed bot-0 (#77764), caps active item reads at 3,
      // and invalidates inactive past-cap bot items for the next Bots revisit (#77793).
      h.setGeneration(2)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      const beforeFeed1 = h.client1.requests.length
      const beforeFeed2 = h.client2.requests.length
      await runAndFlush(h.probe.refetch!.refreshFeed())
      await flushPending(
        () =>
          h.probe.feed?.asks.some(
            (ask) => ask.kind === 'item' && ask.item.uid === 'bot-0-item-0-g2'
          ) ?? false
      )
      expect(countMethods(h.client1, beforeFeed1)).toEqual({
        'worktree.list': 1,
        'bots.list': 1,
        'bots.groups.list': 1,
        'bots.access.list': 1,
        'bots.items.owner.list': 3
      })
      expect(countMethods(h.client2, beforeFeed2)).toEqual({
        'worktree.list': 1,
        'bots.list': 1,
        'bots.groups.list': 1,
        'bots.access.list': 1
      })

      const beforeRevisit2 = h.client2.requests.length
      h.render(true)
      await flushPending(
        () =>
          h.probe.feed?.asks.some(
            (ask) => ask.kind === 'item' && ask.item.uid === 'host-2-bot-4-item-0-g2'
          ) ?? false
      )
      expect(countMethods(h.client2, beforeRevisit2)).toEqual({ 'bots.items.owner.list': 5 })

      // 4. Activity pull-to-refresh with All computers (hostFilter = null): refreshes both hosts.
      h.render(false, true, null)
      await flushPending(() => h.probe.feed !== null && !h.probe.feed.loading)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      const beforeAll1 = h.client1.requests.length
      const beforeAll2 = h.client2.requests.length
      await runAndFlush(
        Promise.all([h.probe.refetch!.refreshAgents(null), h.probe.activityRefetch!()])
      )
      const expectedHostRefresh = {
        'worktree.list': 1,
        'bots.list': 1,
        'bots.groups.list': 1,
        'bots.access.list': 1,
        'bots.items.owner.list': 5
      }
      expect(countMethods(h.client1, beforeAll1)).toEqual(expectedHostRefresh)
      expect(countMethods(h.client2, beforeAll2)).toEqual(expectedHostRefresh)
    } finally {
      h.cleanup()
    }
  })
})
