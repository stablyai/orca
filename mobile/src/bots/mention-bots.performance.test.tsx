import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../src/shared/bots/bot.test-fixture'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  useMobileNativeChatMentionBots,
  type MentionBots
} from '../session/native-chat/composer/menus/use-mobile-native-chat-mention-bots'
import {
  publishHostBots,
  publishHostBotStatuses,
  publishHostBotOthersWork,
  useAllListedHostBots,
  publishHostBot,
  listedHostBotsUpdatedAt
} from './host-bot-store'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { readHostBotPurposes } from './use-bot-purposes'
import { phoneBotSchema } from './host-bots-operations'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
vi.mock('../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => true
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

const bot = phoneBotSchema.parse(makeTestBot())
let renderer: ReactTestRenderer | undefined
afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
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
  await act(async () => publishHostBot('desktop', { ...bot, name: 'Edited' }))
  expect(renders).toBe(hiddenRenders)
  expect(roster()).toHaveLength(2)
})

it('builds the all-host snapshot only for a reader after catalog edits', async () => {
  const key = 'catalog'
  publishHostBots(key, { bots: [bot], hideBotCreated: false })
  const updated = listedHostBotsUpdatedAt(key)
  expect(updated).toBeTypeOf('number')
  const statuses = new Map([[bot.id, 'active' as const]])
  let allocations = 0
  vi.stubGlobal(
    'Map',
    new Proxy(Map, {
      construct(target, args) {
        allocations++
        return Reflect.construct(target, args)
      }
    })
  )
  try {
    publishHostBotStatuses(key, statuses)
    publishHostBotOthersWork(key, {})
    publishHostBot(key, { ...bot, name: 'New' })
  } finally {
    vi.unstubAllGlobals()
  }
  expect(allocations).toBe(0)
  expect(listedHostBotsUpdatedAt(key)).toBe(updated)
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
  await act(async () => publishHostBotOthersWork(key, {}))
  expect(snapshots).toHaveLength(1)
  await act(async () => publishHostBot(key, bot))
  expect(snapshots[1]?.get(key)?.[0]).toBe(bot)
})

it('discards purposes that arrive over a different connection', async () => {
  let epoch = 1
  const client = createFakeRpcClient({ getGeneration: () => epoch })
  const purposes = readHostBotPurposes(client)
  epoch++
  client.requests[0]!.resolve({ id: 'late', ok: true, result: { bots: [] } })
  await expect(purposes).rejects.toBeInstanceOf(ReadCrossedReconnectError)
})
