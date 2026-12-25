// #70483: status ticks and warm mention opens must not rebuild rows or refetch purposes.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { useMobileNativeChatMentionBotMenu } from '../../session/native-chat/composer/menus/use-mobile-native-chat-mention-bot-menu'
import { retainHostEventRouter } from '../../query/host-event-router'
import { hostBotsKey, readHostBots } from '../core/host-bots-read'
import { makeTestBot } from '../../../../src/shared/bots/bot.test-fixture'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  useMobileNativeChatMentionBots,
  type MentionBots
} from '../../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'
import {
  readListedHostBots,
  publishHostBots,
  publishHostBotStatuses,
  publishHostBotOthersWork,
  useAllListedHostBots,
  publishHostBot,
  listedHostBotsUpdatedAt
} from '../core/host-bot-store'
import { ReadCrossedReconnectError } from '../../query/host-query-errors'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { hostQueryOptions } from '../../query/host-query'
import { botPurposesQuery, useBotPurposes } from '../create/use-bot-purposes'
import { phoneBotSchema } from '../core/host-bots-operations'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => true
}))
vi.mock('../../i18n/use-mobile-translation', () => {
  const translate = (_key: string, fallback: string) => fallback
  return { useMobileTranslation: () => translate }
})
vi.mock('../../host-catalog/host-store', () => ({
  loadHostCatalog: async () => []
}))
vi.mock('../../session/native-chat/composer/menus/mobile-native-chat-recent-mentions', () => ({
  useMobileNativeChatRecentMentions: () => []
}))

const bot = phoneBotSchema.parse(makeTestBot())
let renderer: ReactTestRenderer | undefined
afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  vi.restoreAllMocks()
})

it('mounts once, ignores status and work, and reuses purposes on reopen', async () => {
  const client = createFakeRpcClient()
  const target = { client, pairedHostId: 'desktop', hostKey: 'desktop' }
  const cache = new QueryClient()
  let renders = 0
  let menu: MentionBots | undefined
  function Composer({ enabled }: { enabled: boolean }) {
    renders++
    menu = useMobileNativeChatMentionBots(enabled, target)
    return null
  }
  const tree = (enabled: boolean) => (
    <QueryClientProvider client={cache}>
      <Composer enabled={enabled} />
    </QueryClientProvider>
  )
  await act(async () => {
    renderer = create(tree(true))
  })
  expect(renders).toBe(1)
  expect(client.requests).toHaveLength(0)
  await act(async () => publishHostBots('desktop', { bots: [bot], hideBotCreated: false }))
  expect(menu?.bots[0]?.id).toBe(bot.id)
  const listedRenders = renders
  await act(async () => {
    publishHostBotStatuses('desktop', new Map([[bot.id, 'working']]))
    publishHostBotOthersWork('desktop', {})
  })
  expect(renders).toBe(listedRenders)
  const roster = () => client.requests.filter((request) => request.method === 'bots.roster')
  await act(async () => menu?.opened(true))
  expect(roster()).toHaveLength(1)
  expect(roster()[0]?.args[1]).toEqual({ withoutChats: true })
  await act(async () => {
    roster()[0]!.resolve({
      id: 'one',
      ok: true,
      result: { bots: [{ id: bot.id, specialty: 'Builds apps' }] }
    })
  })
  await act(async () => client.streams[0]!.emit({ type: 'botsChanged', kinds: ['status'] }))
  await act(async () => menu?.opened(false))
  await act(async () => menu?.opened(true))
  expect(menu?.bots[0]?.purpose).toBe('Builds apps')
  expect(roster()).toHaveLength(1)
  await act(async () => client.streams.at(-1)!.emit({ type: 'botsChanged', kinds: ['bot'] }))
  await act(async () => menu?.opened(false))
  await act(async () => menu?.opened(true))
  expect(roster()).toHaveLength(2)
  await act(async () => renderer?.update(tree(false)))
  const hiddenRenders = renders
  await act(async () => roster()[1]!.resolve({ id: 'two', ok: true, result: { bots: [] } }))
  expect(client.stateListeners()).toBe(0)
  await act(async () => publishHostBot('desktop', { ...bot, name: 'Edited' }, cache))
  expect(renders).toBe(hiddenRenders)
  expect(roster()).toHaveLength(2)
})

it('keeps catalog snapshots stable across status and work updates', async () => {
  const cache = new QueryClient()
  const key = 'catalog'
  publishHostBots(key, { bots: [bot], hideBotCreated: false })
  const updated = listedHostBotsUpdatedAt(key)
  expect(updated).toBeTypeOf('number')
  publishHostBot(key, { ...bot, name: 'New' }, cache)
  const snapshots: ReadonlyMap<string, readonly (typeof bot)[]>[] = []
  function Reader() {
    const catalog = useAllListedHostBots(true)
    snapshots.push(catalog)
    return null
  }
  await act(async () => {
    renderer = create(<Reader />)
  })
  expect(snapshots[0]?.get(key)?.[0]?.name).toBe('New')
  await act(async () => {
    publishHostBotStatuses(key, new Map([[bot.id, 'active']]))
    publishHostBotOthersWork(key, {})
  })
  expect(snapshots).toHaveLength(1)
  await act(async () => renderer?.update(<Reader />))
  expect(snapshots[1]).toBe(snapshots[0])
  await act(async () => publishHostBot(key, bot, cache))
  expect(snapshots[2]?.get(key)?.[0]).toBe(bot)
  expect(listedHostBotsUpdatedAt(key)).toBe(updated)
})

it.each(['once', 'twice', 'ordinary'])(
  'retries only one crossed purpose read (%s)',
  async (mode) => {
    let epoch = 1
    const client = createFakeRpcClient({ getGeneration: () => epoch })
    let attempts = 0
    client.sendRequest = async () => {
      attempts++
      if (mode === 'ordinary') {
        throw new Error('Unavailable')
      }
      if (attempts === 1 || mode === 'twice') {
        epoch++
      }
      return {
        id: 'roster',
        ok: true,
        result: { bots: [{ id: bot.id, specialty: String(attempts) }] }
      }
    }
    const read = createOrcaQueryClient().fetchQuery(
      hostQueryOptions(botPurposesQuery, client, 'host', { exec: 'local' }, {})
    )
    if (mode === 'once') {
      expect((await read).get(bot.id)).toBe('2')
    } else if (mode === 'twice') {
      await expect(read).rejects.toBeInstanceOf(ReadCrossedReconnectError)
    } else {
      await expect(read).rejects.toThrow('Unavailable')
    }
    expect(attempts).toBe(mode === 'ordinary' ? 1 : 2)
  }
)

it.each([100, 1000])('keeps %i bot and member projections across ten warm opens', async (count) => {
  const client = createFakeRpcClient()
  const cache = new QueryClient()
  const pairedHostId = `warm-${count}`
  const hostKey = hostBotsKey(pairedHostId)
  const target = { client, pairedHostId, hostKey }
  const bots = Array.from({ length: count }, (_, i) => ({ ...bot, id: String(i) }))
  publishHostBots(hostKey, { bots, hideBotCreated: false })
  const router = retainHostEventRouter(cache, pairedHostId, client)
  const stream = client.streams[0]!
  stream.emit({ type: 'ready' })
  let menu: MentionBots | undefined
  const catalogs = new Set<MentionBots['bots'] | undefined>()
  type Matcher = ReturnType<typeof useMobileNativeChatMentionBotMenu>['nameMatches']
  const matchers = new Set<Matcher>()
  let matcher: Matcher
  function Composer() {
    menu = useMobileNativeChatMentionBots(true, target)
    const { nameMatches } = useMobileNativeChatMentionBotMenu(menu)
    catalogs.add(menu?.bots)
    matcher = nameMatches
    matchers.add(nameMatches)
    return null
  }
  const roster = () => client.requests.filter((r) => r.method === 'bots.roster')
  try {
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={cache}>
          <Composer />
        </QueryClientProvider>
      )
    })
    await act(async () => menu?.opened(true))
    await act(async () =>
      roster()[0]!.resolve({
        id: 'one',
        ok: true,
        result: { bots: bots.map(({ id }) => ({ id, specialty: 'Original' })) }
      })
    )
    await act(async () => menu?.opened(false))
    await act(async () => menu?.opened(true))
    expect(menu?.bots[0]?.purpose).toBe('Original')
    catalogs.clear()
    matchers.clear()
    catalogs.add(menu?.bots)
    matchers.add(matcher)
    const start = Date.now()
    const now = vi.spyOn(Date, 'now')
    for (let i = 0; i < 15; i++) {
      now.mockReturnValue(start + i * 4000)
      stream.emit({ type: 'botsChanged', kinds: ['groups'] })
      stream.emit({ type: 'botsChanged', kinds: ['access'] })
    }
    stream.emit({
      type: 'botsChanged',
      kinds: ['status', 'workers', 'chats', 'threads', 'items', 'counts', 'othersWork']
    })
    stream.emit({ type: 'relayHostsChanged' })
    for (let i = 0; i < 10; i++) {
      await act(async () => menu?.opened(false))
      await act(async () => menu?.opened(true))
    }
    expect(roster()).toHaveLength(1)
    expect(catalogs.size).toBe(1)
    expect(matchers.size).toBe(1)
    for (let edit = 1; edit <= 10; edit++) {
      const name = `Edited ${edit}`
      const purpose = `New ${edit}`
      await act(async () => publishHostBot(hostKey, { ...bots[0]!, name }, cache))
      expect(roster()).toHaveLength(edit + 1)
      await act(async () =>
        roster()[edit]!.resolve({
          id: String(edit),
          ok: true,
          result: { bots: [{ id: '0', specialty: purpose }] }
        })
      )
      await act(async () => menu?.opened(false))
      expect(menu?.bots[0]).toMatchObject({ name, purpose })
      await act(async () => menu?.opened(true))
    }
    expect(
      cache.getQueryCache().findAll({ queryKey: ['orca', pairedHostId, 'bots.purposes'] })
    ).toHaveLength(1)
  } finally {
    router.release()
  }
})

it('does not start a list after close or read purposes for an empty catalog', async () => {
  const client = createFakeRpcClient()
  const target = { client, pairedHostId: 'cold', hostKey: hostBotsKey('cold') }
  let menu: MentionBots | undefined
  function Composer() {
    menu = useMobileNativeChatMentionBots(true, target)
    return null
  }
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={new QueryClient()}>
        <Composer />
      </QueryClientProvider>
    )
  })
  await act(async () => menu?.opened(true))
  expect(client.requests.map((r) => r.method)).toEqual(['status.get'])
  await act(async () => menu?.opened(false))
  await act(async () => client.requests[0]!.resolve(statusReply))
  await act(async () => publishHostBots(target.hostKey, { bots: [], hideBotCreated: false }))
  await act(async () => menu?.opened(true))
  expect(client.requests.map((r) => r.method)).toEqual(['status.get'])
})

const statusReply = {
  id: 'status',
  ok: true as const,
  result: { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] }
}

it('isolates list and purpose replies when the connected client changes under one key', async () => {
  const first = createFakeRpcClient()
  const second = createFakeRpcClient()
  const cache = new QueryClient()
  const key = hostBotsKey('switch')
  let purpose: string | undefined
  function Reader({ client }: { client: typeof first }) {
    purpose = useBotPurposes(client, 'switch').get(bot.id)
    return null
  }
  const tree = (client: typeof first) => (
    <QueryClientProvider client={cache}>
      <Reader client={client} />
    </QueryClientProvider>
  )
  await act(async () => {
    renderer = create(tree(first))
  })
  const old = readHostBots(first, key)
  await act(async () => first.requests[1]!.resolve(statusReply))
  await act(async () => renderer?.update(tree(second)))
  const current = readHostBots(second, key)
  await act(async () => second.requests[1]!.resolve(statusReply))
  for (const client of [second, first]) {
    expect(client.requests.map((r) => r.method)).toEqual(['bots.roster', 'status.get', 'bots.list'])
    const name = client === second ? 'Current' : 'Old'
    await act(async () => {
      client.requests[0]!.resolve({
        id: 'roster',
        ok: true,
        result: { bots: [{ id: bot.id, specialty: name }] }
      })
      client.requests[2]!.resolve({
        id: 'list',
        ok: true,
        result: { bots: [{ ...bot, name }], botsEnabled: true, hideBotCreatedWorkspaces: false }
      })
    })
  }
  expect((await current).kind).toBe('bots')
  expect((await old).kind).toBe('unreadable')
  await act(async () => renderer?.update(tree(second)))
  expect(purpose).toBe('Current')
  expect(readListedHostBots(key)[0]?.name).toBe('Current')
})

it('limits catalog edits to their source and relay changes to server purposes', async () => {
  const desktop = createFakeRpcClient()
  const relay = createFakeRpcClient()
  const cache = new QueryClient()
  function Readers() {
    useBotPurposes(desktop, 'paired')
    useBotPurposes(relay, 'paired', 'runtime:server')
    return null
  }
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={cache}>
        <Readers />
      </QueryClientProvider>
    )
  })
  const reply = { id: 'read', ok: true as const, result: { bots: [] } }
  await act(async () => publishHostBot(hostBotsKey('paired', 'runtime:server'), bot, cache))
  expect(desktop.requests).toHaveLength(1)
  expect(relay.requests).toHaveLength(2)
  await act(async () =>
    relay.requests[1]!.resolve({
      ...reply,
      result: { bots: [{ id: bot.id, specialty: 'After edit' }] }
    })
  )
  await act(async () => {
    for (const client of [desktop, relay]) {
      client.streams[0]!.emit({ type: 'ready' })
      client.requests[0]!.resolve(reply)
    }
  })
  const server = cache.getQueryCache().find({
    queryKey: ['orca', 'paired', 'bots.purposes', { exec: 'runtime:server' }],
    exact: false
  })
  expect(server?.state.data).toEqual(new Map([[bot.id, 'After edit']]))
  const stream = desktop.streams[0]!
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 4000)
  await act(async () => stream.emit({ type: 'botsChanged', kinds: ['access'] }))
  expect(desktop.requests).toHaveLength(1)
  await act(async () => {
    stream.emit({ type: 'botsChanged', kinds: ['settings'] })
    stream.emit({ type: 'botsChanged', kinds: ['bot'] })
  })
  expect(desktop.requests).toHaveLength(2)
  expect(relay.requests).toHaveLength(2)
  await act(async () => stream.emit({ type: 'relayHostsChanged' }))
  expect(desktop.requests).toHaveLength(2)
  expect(relay.requests).toHaveLength(3)
  await act(async () => {
    desktop.requests[1]!.resolve(reply)
    relay.requests[2]!.resolve(reply)
  })
})

it('keeps a shared probe for the reader that still needs the list', async () => {
  const client = createFakeRpcClient({ getLastConnectedAt: () => 1 })
  const key = hostBotsKey('shared')
  let open = true
  const closed = readHostBots(client, key, undefined, () => open)
  const remaining = readHostBots(client, key)
  open = false
  await act(async () => client.requests[0]!.resolve(statusReply))
  expect(client.requests.map((r) => r.method)).toEqual(['status.get', 'bots.list'])
  client.requests[1]!.resolve({
    id: 'list',
    ok: true,
    result: { bots: [bot], botsEnabled: false, hideBotCreatedWorkspaces: false }
  })
  expect((await closed).kind).toBe('unreadable')
  expect(await remaining).toMatchObject({ kind: 'bots', bots: [] })
})

it('accepts the initial connection but drops a list that crosses another reconnect', async () => {
  let connectedAt: number | null = null
  const client = createFakeRpcClient({
    getState: () => (connectedAt ? 'connected' : 'disconnected'),
    getLastConnectedAt: () => connectedAt
  })
  const key = hostBotsKey('waiting')
  const first = readHostBots(client, key)
  connectedAt = 1
  await act(async () => client.requests[0]!.resolve(statusReply))
  const listing = {
    id: 'list',
    ok: true as const,
    result: { bots: [bot], botsEnabled: true, hideBotCreatedWorkspaces: false }
  }
  expect(client.requests[1]?.method).toBe('bots.list')
  client.requests[1]!.resolve(listing)
  expect((await first).kind).toBe('bots')
  const late = readHostBots(client, key)
  await act(async () => client.requests[2]!.resolve(statusReply))
  connectedAt = 2
  client.requests[3]!.resolve({ ...listing, result: { ...listing.result, bots: [] } })
  expect((await late).kind).toBe('unreadable')
  expect(readListedHostBots(key)).toHaveLength(1)
})
