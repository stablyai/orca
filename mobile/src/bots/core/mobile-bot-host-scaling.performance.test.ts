// Guards #85126 against scanning and refreshing every server for one mobile bot change.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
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
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { serverRouteRpcClient } from '../../worktree/execution-hosts/server-route-rpc-client'
import {
  forgetBotAvatarClients,
  hasWaitingBotAvatar,
  noteListedBots,
  useBotAvatarUpload
} from '../avatars/bot-avatar-uploads'
import { mobileMentionReadLimiter, useBotPurposes } from '../create/use-bot-purposes'
import {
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
        expect(removed.has(key + '\0same')).toBe(true)
      }
    } finally {
      act(() => view.unmount())
      forgetBotAvatarClients(pair)
    }
  }
)

async function watchPurposes(io: ReturnType<typeof countIo>, size: number, watchers = size) {
  let generation = 1
  const client = createFakeRpcClient({ getGeneration: () => generation })
  const seen: (string | undefined)[] = []
  const reply = { wait: Promise.resolve(), fail: false, specialty: '' }
  const cache = new QueryClient()
  const hosts = servers(size).map((hostId) => ({
    hostId,
    label: 'Server ' + hostId,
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
  function Observer({ exec, active }: { active: boolean; exec: `runtime:${string}` }) {
    const purpose = useBotPurposes(serverRouteRpcClient(client, exec), 'pair', exec, active).get(
      'bot'
    )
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
  act(() => {
    view = create(tree(hosts.slice(0, watchers)))
  })
  const advance = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
  }
  await advance()
  expect(purposes.size).toBe(watchers)
  reads.length = 0
  const desktop = client.streams.find((s) => !s.envelope?.executionHost)
  const server = client.streams.find((s) => s.envelope?.executionHost === 'runtime:0')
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
      generation++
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

it.each(['single', 'repeated'])(
  'admits only the current queued roster after %s server returns',
  async (mode) => {
    vi.useFakeTimers()
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => watchPurposes(io, size, 1),
        async (
          { server, advance, returnServer, reads, feed, reply, seen, render, hosts },
          size
        ) => {
          const gate = Promise.withResolvers<void>()
          const holds = Array.from({ length: 4 }, () =>
            mobileMentionReadLimiter.run(() => gate.promise)
          )
          const returns = mode === 'single' ? 1 : size
          try {
            server.emit({ type: 'botsChanged', kinds: ['bot'] })
            await advance()
            expect(mobileMentionReadLimiter.pending()).toBe(1)
            for (let i = 0; i < returns; i++) {
              await returnServer()
            }
            expect(feed.getServerReturns('runtime:0')?.count).toBe(returns)
            expect(reads).toEqual([])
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
        },
        { n: 10, ceiling: { fs: 0, rpc: 1, sql: 0 }, io, cleanup: (state) => state.cleanup() }
      )
    } finally {
      io.restore()
    }
  }
)

it.each(['reconnect', 'returnServer'] as const)(
  'keeps descriptions through a pending and failed %s refresh',
  async (event) => {
    vi.useFakeTimers()
    const io = countIo()
    const state = await watchPurposes(io, 2, 1)
    const { seen, reads, reply, cache, advance, render, hosts } = state
    const gate = Promise.withResolvers<void>()
    try {
      render([hosts[0]], false)
      expect.soft(seen.at(-1)).toBeUndefined()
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
      render([hosts[1]])
      expect(seen.at(-1)).toBeUndefined()
    } finally {
      gate.resolve()
      state.cleanup()
      io.restore()
    }
  }
)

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
