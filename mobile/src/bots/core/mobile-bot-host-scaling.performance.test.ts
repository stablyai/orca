// Guards #85126 against scanning and refreshing every server for one mobile bot change.
import { hashKey, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  countIo,
  expectIoAtScale
} from '../../../../src/shared/testing/operation-count.test-support'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostQueryOptions } from '../../query/host-query'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { serverRouteRpcClient } from '../../worktree/execution-hosts/server-route-rpc-client'
import {
  forgetBotAvatarClients,
  hasWaitingBotAvatar,
  noteListedBots,
  useBotAvatarUpload
} from '../avatars/bot-avatar-uploads'
import {
  botPurposesQuery,
  mobileMentionReadLimiter,
  readHostBotPurposesRaw,
  useBotPurposes
} from '../create/use-bot-purposes'
import { webhookCardRead } from '../../session/native-chat/transcript/bot-cards/mobile-bot-card-operations'
import { HOST_REFRESH_FALLBACK_MS } from '../../worktree/execution-hosts/host-worktree-refresh'
import { startHostBotRefresh } from './host-bot-refresh'
import { botClientId } from './host-bots-read'
import {
  BOT_PURPOSES_FAMILY,
  evictUnwatchedHostBots,
  forgetHostBots,
  publishHostBots,
  publishHostBotOthersWork,
  publishHostBotStatuses,
  readListedHostBotsForSource,
  subscribeHostBots
} from './host-bot-store'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default }
}))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// #88057: a late read must not release the newer poll and fill the chat request queue.
it('bounds webhook reads across a silent stream, a notice and a late reply', async () => {
  vi.useFakeTimers()
  const io = countIo()
  try {
    await expectIoAtScale(
      () => {
        const client = createFakeRpcClient()
        io.spy('rpc', client, 'sendRequest')
        return client
      },
      async (client, ticks) => {
        const poll = () => vi.advanceTimersByTimeAsync(ticks * HOST_REFRESH_FALLBACK_MS)
        const stop = startHostBotRefresh({
          client,
          appState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
          listed: () => false,
          refresh: () => webhookCardRead.request(client, { hookId: 'waiting' })
        })
        const stream = client.streams[0]
        await poll()
        stream.emit({ type: 'ready' })
        stream.emit({ type: 'botsChanged', kinds: ['bot'] })
        await poll()
        client.requests[0].resolve(rpcSuccess('late', {}))
        await poll()
        stream.emit({ type: 'end' })
        await poll()
        stop()
        for (const request of client.requests) {
          request.resolve(rpcSuccess('closed', {}))
        }
        await poll()
      },
      // Initial read, catch-up on ready, notice and one unlisted retry.
      { n: 6, ceiling: { fs: 0, rpc: 4, sql: 0 }, io }
    )
  } finally {
    io.restore()
  }
})

// #90427: every bot refresher (route bot, Slack mirror, card and store watches) took its own
// runtime.clientEvents slot of the page's 32 instead of joining the connection's shared stream.
it('opens one client events stream for every bot refresher on a connection', async () => {
  const io = countIo()
  try {
    await expectIoAtScale(
      () => {
        const client = createFakeRpcClient()
        io.spy('rpc', client, 'subscribe')
        return client
      },
      async (client, size) => {
        const stops = Array.from({ length: size }, () =>
          startHostBotRefresh({
            client,
            appState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
            listed: () => true,
            refresh: () => undefined
          })
        )
        stops.forEach((stop) => stop())
        await Promise.resolve()
        expect(client.streams.map((stream) => stream.unsubscribes)).toEqual([1])
      },
      { n: 5, ceiling: { fs: 0, rpc: 1, sql: 0 }, io }
    )
  } finally {
    io.restore()
  }
})

const servers = (size: number) => Array.from({ length: size }, (_, i) => `runtime:${i}` as const)

it.each([10, 100])('wakes only the changed catalog among %i watchers until reset', (size) => {
  const keys = servers(size).map((exec) => `pair\n${exec}`)
  const wakes: string[] = []
  const all: (string | undefined)[] = []
  const off = keys.map((key) => subscribeHostBots(() => wakes.push(key), key))
  const stop = subscribeHostBots((key) => all.push(key))
  const first = keys[0]
  try {
    publishHostBots(first, { bots: [], hideBotCreated: false })
    publishHostBotStatuses(first, new Map([['bot', 'active']]))
    publishHostBotOthersWork(first, {})
    expect(wakes).toEqual([first])
    expect(all).toEqual([first])
    expect(evictUnwatchedHostBots(first)).toBe(false)
    expect(readListedHostBotsForSource(first)).toEqual([])
    off[0]()
    off[0]()
    expect(readListedHostBotsForSource(first)).toBeUndefined()
    publishHostBots(keys[1], { bots: [], hideBotCreated: false })
    wakes.length = 0
    forgetHostBots('pair')
    expect(wakes).toEqual(keys.slice(1))
    expect(all).toEqual([first, first, keys[1], undefined])
  } finally {
    stop()
    off.forEach((unsubscribe) => unsubscribe())
    forgetHostBots('pair')
  }
})

it.each([10, 100])(
  'lists %i avatar owners without walking unrelated entries and releases their keys',
  async (size) => {
    const client = createFakeRpcClient()
    const pair = `avatars-${size}`
    const keys = servers(size).map((exec) => `${pair}\n${exec}`)
    const bot = { id: 'same', avatar: 'upload' }
    const first = keys[0]
    let visits = 0
    const iterate = vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function (
      this: Map<unknown, unknown>
    ) {
      visits += this.size
      return this.entries()
    })
    for (const key of keys) {
      noteListedBots(client, key, [bot])
    }
    noteListedBots(client, first, [])
    iterate.mockRestore()
    function Avatar() {
      useBotAvatarUpload(bot.id, bot.avatar, first)
      return null
    }
    let view!: ReturnType<typeof create>
    try {
      act(() => {
        view = create(createElement(Avatar))
      })
      expect(hasWaitingBotAvatar(first)).toBe(true)
      client.sendRequest = async () => rpcSuccess('avatar', { png: 'image' })
      await act(async () => {
        noteListedBots(client, first, [bot])
      })
      expect(hasWaitingBotAvatar(first)).toBe(false)
      const remove = vi.spyOn(Map.prototype, 'delete')
      forgetBotAvatarClients(pair)
      const removed = new Set(remove.mock.calls.map(([key]) => key))
      remove.mockRestore()
      expect(visits).toBe(0)
      for (const key of keys) {
        expect(removed.has(key)).toBe(true)
        expect(removed.has(`${key}\0same`)).toBe(true)
      }
    } finally {
      act(() => view.unmount())
      forgetBotAvatarClients(pair)
    }
  }
)

async function watchPurposes(
  io: ReturnType<typeof countIo>,
  size: number,
  watchers: number | 'last' = size,
  route: 'local' | 'routed' | 'scoped' = 'routed',
  prefetch = false
) {
  let generation = 1
  let connected = true
  const client = createFakeRpcClient({
    getGeneration: () => generation,
    getState: () => (connected ? 'connected' : 'disconnected')
  })
  const seen: (string | undefined)[] = []
  const reply = { wait: Promise.resolve(), fail: false, specialty: '' }
  const cache = new QueryClient()
  const hosts = servers(size).map((hostId) => ({
    hostId,
    label: `Server ${hostId}`,
    health: 'available',
    relay: 'ready'
  }))
  const reads: string[] = []
  const roster = io.wrap('rpc', (exec: string) => {
    reads.push(exec)
    return { bots: [{ id: 'bot', specialty: reply.specialty || exec }] }
  })
  client.sendRequest = async (method, _, options) => {
    if (method !== 'bots.roster') {
      return rpcSuccess(method, { hosts: hosts.map((host) => ({ ...host })) })
    }
    const data = roster(String(options?.envelope?.executionHost))
    await reply.wait
    if (reply.fail) {
      throw new Error('Roster unavailable')
    }
    return rpcSuccess(method, data)
  }
  const feed = relayHostsFeed(client)
  const stop = feed.subscribe(() => {}, true)
  await feed.read()
  const purposes = new Set<string>()
  const targetFor = (exec: `runtime:${string}`) =>
    route === 'scoped'
      ? scopeRpcClientToExecutionHost(client, exec)
      : serverRouteRpcClient(client, exec)
  if (prefetch) {
    const exec = hosts[0].hostId
    const target = targetFor(exec)
    const options = hostQueryOptions(
      botPurposesQuery,
      target,
      'pair',
      { exec },
      { clientId: botClientId(target) }
    )
    await cache.prefetchQuery({ ...options, queryFn: () => readHostBotPurposesRaw(target, exec) })
  }
  function Observer({ exec, active }: { active: boolean; exec: `runtime:${string}` }) {
    const target = targetFor(exec)
    const purpose = useBotPurposes(
      route === 'local' ? client : target,
      'pair',
      route === 'local' ? undefined : exec,
      active
    ).get('bot')
    seen.push(purpose)
    if (purpose) {
      purposes.add(purpose)
    }
    return null
  }
  let view!: ReturnType<typeof create>
  const tree = (targets: typeof hosts, active = true) =>
    createElement(
      QueryClientProvider,
      { client: cache },
      targets.map(({ hostId }, key) => createElement(Observer, { key, exec: hostId, active }))
    )
  const watched = watchers === 'last' ? hosts.slice(-1) : hosts.slice(0, watchers)
  act(() => {
    view = create(tree(watched))
  })
  const advance = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
  }
  await advance()
  expect(purposes.size).toBe(watched.length)
  if (prefetch) {
    expect(reads).toEqual(['runtime:0'])
  }
  reads.length = 0
  const desktop = client.streams.find((s) => !s.envelope?.executionHost)
  const server =
    route === 'local'
      ? desktop
      : client.streams.find((s) => s.envelope?.executionHost === watched[0].hostId)
  if (!desktop || !server) {
    throw new Error('Missing relay or server stream')
  }
  const notice = async () => {
    desktop.emit({ type: 'relayHostsChanged' })
    server.emit({ type: 'relayHostsChanged' })
    await advance()
  }
  return {
    reply,
    seen,
    cache,
    render(targets: typeof hosts, active = true) {
      act(() => view.update(tree(targets, active)))
    },
    async reconnect() {
      connected = false
      generation++
      act(() => client.pushState('disconnected'))
      await advance()
      expect(reads).toEqual([])
      connected = true
      act(() => client.pushState('connected'))
      await advance()
    },
    async returnServer() {
      hosts[0].relay = 'unavailable'
      await notice()
      hosts[0].relay = 'ready'
      await notice()
    },
    hosts,
    reads,
    notice,
    advance,
    server,
    feed,
    cleanup() {
      act(() => view.unmount())
      stop()
      cache.clear()
    }
  }
}

it('reads one roster per server return or bot edit and none for three relay notices', async () => {
  vi.useFakeTimers()
  const io = countIo()
  try {
    await expectIoAtScale(
      (size) => watchPurposes(io, size),
      async ({ hosts, reads, notice, advance, server, feed }) => {
        hosts[0].label = 'Renamed'
        for (let i = 0; i < 3; i++) {
          await notice()
        }
        expect(reads).toEqual([])
        hosts[0].relay = 'unavailable'
        await notice()
        expect(reads).toEqual([])
        hosts[0].relay = 'ready'
        await notice()
        expect(feed.getServerReturns('runtime:0')?.count).toBe(1)
        expect(reads).toEqual(['runtime:0'])
        server.emit({ type: 'botsChanged', kinds: ['bot'] })
        await advance()
        expect(reads).toEqual(['runtime:0', 'runtime:0'])
      },
      { n: 10, ceiling: { fs: 0, rpc: 2, sql: 0 }, io, cleanup: (state) => state.cleanup() }
    )
  } finally {
    io.restore()
  }
})

it.each([1, 10, 100])(
  'admits only the current queued roster after %s server returns',
  async (returns) => {
    vi.useFakeTimers()
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => watchPurposes(io, size, 1),
        async ({
          server,
          advance,
          returnServer,
          reads,
          feed,
          reply,
          seen,
          render,
          hosts,
          cache
        }) => {
          const gate = Promise.withResolvers<void>()
          const holds = Array.from({ length: 4 }, () =>
            mobileMentionReadLimiter.run(() => gate.promise)
          )
          seen.length = 0
          try {
            server.emit({ type: 'botsChanged', kinds: ['bot'] })
            await advance()
            expect(mobileMentionReadLimiter.pending()).toBe(1)
            for (let i = 0; i < returns; i++) {
              await returnServer()
            }
            expect(feed.getServerReturns('runtime:0')?.count).toBe(returns)
            expect(reads).toEqual([])
            expect.soft(mobileMentionReadLimiter.pending()).toBe(1)
            expect
              .soft(cache.isFetching({ queryKey: ['orca', 'pair', BOT_PURPOSES_FAMILY] }))
              .toBe(1)
            expect.soft(seen.length).toBe(0)
            // A second reader joining and leaving must not cancel the survivor's queued read.
            render([hosts[0], hosts[0]])
            render([hosts[0]])
            reply.specialty = 'Updated'
          } finally {
            gate.resolve()
            await Promise.all(holds)
            await advance()
          }
          expect(reads).toEqual(['runtime:0'])
          expect(seen.at(-1)).toBe('Updated')
          const matches = vi.spyOn(botPurposesQuery.signal!, 'matches')
          server.emit({ type: 'botsChanged', kinds: ['bot'] })
          expect.soft(matches.mock.calls.length).toBe(1)
          matches.mockRestore()
          await advance()
        },
        { n: 10, ceiling: { fs: 0, rpc: 2, sql: 0 }, io, cleanup: (state) => state.cleanup() }
      )
    } finally {
      io.restore()
    }
  }
)

const remoteRefreshes = [
  ['routed', 'reconnect'],
  ['scoped', 'reconnect'],
  ['routed', 'returnServer'],
  ['scoped', 'returnServer']
] as const

it.each(remoteRefreshes)('avoids exact cache scans on %s %s', async (route, event) => {
  vi.useFakeTimers()
  const io = countIo()
  try {
    await expectIoAtScale(
      async (size) => {
        const state = await watchPurposes(io, 10, 1, route)
        const hash = vi.fn(hashKey)
        state.cache.setQueryDefaults(['unrelated'], { queryKeyHashFn: hash })
        for (let i = 0; i < size; i++) {
          state.cache.setQueryData(['unrelated', i], i)
        }
        hash.mockClear()
        return { ...state, hash }
      },
      async (state) => {
        const scans = vi.spyOn(state.cache.getQueryCache(), 'findAll')
        state.render([])
        state.render([state.hosts[0]])
        await state[event]()
        expect.soft(state.hash).not.toHaveBeenCalled()
        expect.soft(scans.mock.calls.filter(([filters]) => filters?.exact)).toHaveLength(0)
        expect(state.reads).toEqual(['runtime:0'])
      },
      { n: 10, ceiling: { fs: 0, rpc: 1, sql: 0 }, io, cleanup: (state) => state.cleanup() }
    )
  } finally {
    io.restore()
  }
})

it('adds no route searches on unrelated renames even while waiting for a server', async () => {
  vi.useFakeTimers()
  const io = countIo()
  try {
    await expectIoAtScale(
      (size) => watchPurposes(io, size, 'last'),
      async ({ hosts, feed, notice, reconnect, reads }) => {
        const watched = hosts.at(-1)
        if (!watched) {
          throw new Error('Expected at least one host')
        }
        const snapshot = feed.getLastReadSnapshot
        let comparisons = 0
        vi.spyOn(feed, 'getLastReadSnapshot').mockImplementation(() => {
          const list = snapshot()
          return (
            list &&
            new Proxy(list, {
              get(target, key, receiver) {
                if (typeof key === 'string' && /^\d+$/.test(key)) {
                  comparisons++
                }
                return Reflect.get(target, key, receiver)
              }
            })
          )
        })
        const rename = async (label: string) => {
          comparisons = 0
          hosts[0].label = label
          await notice()
          expect(feed.getAllSnapshot()?.[0].label).toBe(label)
          // The two existing route observers each traverse the list once.
          expect.soft(comparisons, label).toBe(2 * hosts.length)
          expect(reads).toEqual([])
        }
        await rename('Idle')
        watched.relay = 'unavailable'
        await notice()
        await reconnect()
        await rename('Waiting')
        watched.relay = 'ready'
        await notice()
        expect(reads).toEqual([watched.hostId])
      },
      { n: 10, ceiling: { fs: 0, rpc: 1, sql: 0 }, io, cleanup: (state) => state.cleanup() }
    )
  } finally {
    io.restore()
  }
})

it('waits for the routed server when the desktop reconnects first', async () => {
  vi.useFakeTimers()
  const io = countIo()
  try {
    await expectIoAtScale(
      (size) => watchPurposes(io, size, 1),
      async ({ hosts, notice, reconnect, reads }) => {
        hosts[0].relay = 'unavailable'
        await notice()
        await reconnect()
        expect.soft([...reads]).toEqual([])
        hosts[0].relay = 'ready'
        await notice()
        expect.soft(reads).toEqual(['runtime:0'])
      },
      { n: 10, ceiling: { fs: 0, rpc: 1, sql: 0 }, io, cleanup: (state) => state.cleanup() }
    )
  } finally {
    io.restore()
  }
})

it.each(remoteRefreshes)(
  'keeps %s descriptions through a pending and failed %s refresh',
  async (route, event) => {
    vi.useFakeTimers()
    const io = countIo()
    const state = await watchPurposes(io, 2, 1, route)
    const { seen, reads, reply, cache, advance, render, hosts } = state
    const gate = Promise.withResolvers<void>()
    try {
      render([hosts[0]], false)
      expect.soft(seen.at(-1)).toBe('runtime:0')
      reply.wait = gate.promise
      reply.fail = true
      seen.length = 0
      render([hosts[0]])
      await state[event]()
      expect(reads).toEqual(['runtime:0'])
      expect(cache.isFetching()).toBe(1)
      expect.soft(new Set(seen)).toEqual(new Set(['runtime:0']))
      gate.resolve()
      await advance()
      expect(cache.isFetching()).toBe(0)
      expect(new Set(seen)).toEqual(new Set(['runtime:0']))
      reply.fail = false
      seen.length = 0
      render([hosts[1]])
      expect(new Set(seen)).toEqual(new Set([undefined]))
      await advance()
      expect(new Set(seen)).toEqual(new Set([undefined, 'runtime:1']))
      expect(seen.at(-1)).toBe('runtime:1')
    } finally {
      gate.resolve()
      state.cleanup()
      io.restore()
    }
  }
)

it.each(['local', 'routed', 'scoped'] as const)(
  'renders once per settled %s edit and drops disabled demand',
  async (route) => {
    vi.useFakeTimers()
    const io = countIo()
    const { seen, reads, reply, server, advance, render, hosts, cleanup } = await watchPurposes(
      io,
      2,
      1,
      route
    )
    const gate = Promise.withResolvers<void>()
    try {
      expect.soft(seen.length).toBe(2)
      seen.length = 0
      reply.specialty = 'Edited'
      server.emit({ type: 'botsChanged', kinds: ['bot'] })
      await advance()
      expect.soft(seen).toEqual(['Edited'])
      const holds = Array.from({ length: 4 }, () =>
        mobileMentionReadLimiter.run(() => gate.promise)
      )
      server.emit({ type: 'botsChanged', kinds: ['bot'] })
      await advance()
      expect(mobileMentionReadLimiter.pending()).toBe(1)
      render([hosts[0]], false)
      expect.soft(seen.at(-1)).toBe('Edited')
      gate.resolve()
      await Promise.all(holds)
      await advance()
      expect(reads).toHaveLength(1)
    } finally {
      gate.resolve()
      cleanup()
      io.restore()
    }
  }
)

for (const prefetch of [false, true]) {
  it.each(remoteRefreshes)(
    `refreshes a ${prefetch ? 'prefetched' : 'cached'} %s roster after %s while unmounted`,
    async (route, event) => {
      vi.useFakeTimers()
      const io = countIo()
      const state = await watchPurposes(io, 2, 1, route, prefetch)
      const { seen, reads, reply, advance, render, hosts, cleanup } = state
      try {
        render([])
        await state[event]()
        expect(reads).toEqual([])
        seen.length = 0
        reply.specialty = 'Updated'
        render([hosts[0]])
        expect.soft(seen).toEqual(['runtime:0'])
        await advance()
        expect(reads).toEqual(['runtime:0'])
        expect(seen).toEqual(['runtime:0', 'Updated'])
      } finally {
        cleanup()
        io.restore()
      }
    }
  )
}

it('retries a scoped roster already on the wire when its server returns', async () => {
  vi.useFakeTimers()
  const io = countIo()
  const { seen, reads, reply, server, returnServer, advance, cleanup } = await watchPurposes(
    io,
    2,
    1,
    'scoped'
  )
  const gate = Promise.withResolvers<void>()
  try {
    seen.length = 0
    reply.wait = gate.promise
    reply.specialty = 'Stale'
    server.emit({ type: 'botsChanged', kinds: ['bot'] })
    await advance()
    await returnServer()
    expect(reads).toEqual(['runtime:0'])
    reply.specialty = 'Updated'
    gate.resolve()
    await advance()
    expect(reads).toEqual(['runtime:0', 'runtime:0'])
    expect(seen).toEqual(['Updated'])
  } finally {
    gate.resolve()
    cleanup()
    io.restore()
  }
})

it('retries a local roster that crossed a reconnect while the reader is still mounted', async () => {
  vi.useFakeTimers()
  let generation = 1
  const client = createFakeRpcClient({ getGeneration: () => generation })
  client.sendRequest = async (method) => {
    const specialty = generation === 1 ? 'Stale' : 'Current'
    generation = 2
    return rpcSuccess(method, { bots: [{ id: 'bot', specialty }] })
  }
  const cache = new QueryClient()
  const seen = new Set<string>()
  function Reader() {
    const purpose = useBotPurposes(client, 'pair').get('bot')
    if (purpose) {
      seen.add(purpose)
    }
    return null
  }
  let view!: ReturnType<typeof create>
  act(() => {
    view = create(createElement(QueryClientProvider, { client: cache }, createElement(Reader)))
  })
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect([...seen]).toEqual(['Current'])
  } finally {
    act(() => view.unmount())
    cache.clear()
  }
})
