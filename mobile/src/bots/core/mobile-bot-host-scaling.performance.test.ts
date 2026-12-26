// Guards mobile bot discovery against scanning and refreshing every server for one host change.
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
import { useBotPurposes } from '../create/use-bot-purposes'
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

it('reads one roster per server return or bot edit and none for three relay notices', async () => {
  vi.useFakeTimers()
  const io = countIo()
  try {
    await expectIoAtScale(
      async (size) => {
        const client = createFakeRpcClient()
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
          return { bots: [{ id: 'bot', specialty: exec }] }
        })
        client.sendRequest = async (method, _, options) =>
          rpcSuccess(
            method,
            method === 'bots.roster' ? roster(String(options?.envelope?.executionHost)) : { hosts }
          )
        const feed = relayHostsFeed(client)
        const stop = feed.subscribe(() => {}, true)
        await feed.read()
        const purposes = new Set<string>()
        function Observer({ exec }: { exec: `runtime:${string}` }) {
          const purpose = useBotPurposes(serverRouteRpcClient(client, exec), 'pair', exec).get(
            'bot'
          )
          if (purpose) {
            purposes.add(purpose)
          }
          return null
        }
        let view!: ReturnType<typeof create>
        act(() => {
          view = create(
            createElement(
              QueryClientProvider,
              { client: cache },
              hosts.map(({ hostId }) => createElement(Observer, { key: hostId, exec: hostId }))
            )
          )
        })
        const advance = async () => {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(3100)
          })
        }
        await advance()
        expect(purposes.size).toBe(size)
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
      },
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
