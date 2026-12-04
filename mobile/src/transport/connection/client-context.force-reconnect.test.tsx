import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { HostProfile } from '../../host-catalog/host-profile'
import { readHostBotsEntry } from '../../bots/host-bot-store'
import { resetHostBotsLifetimeForTest } from '../../bots/host-bots-lifetime'
import { hostBotsKey, readHostBots } from '../../bots/host-bots-read'
import { listReply, statusReply, type wire } from '../../bots/test-support/host-bots-wire'
import { RpcClientProvider } from './client-context'
import { useForceReconnect, useHostClient } from './host-client-hooks'

const host: HostProfile = {
  id: 'h',
  name: 'Desk',
  endpoint: 'ws://10.0.0.2:6768',
  deviceToken: 't',
  lastConnected: 0,
  publicKeyB64: ''
}

// Each client the provider opens, as a fake connection whose reads the test answers.
const links = vi.hoisted((): ReturnType<typeof wire>[] => [])
// The host catalog's read, held while the replacement opens: the window between the old client closing and the
// new one owning the host's reads.
const catalog = vi.hoisted(
  (): { held: { promise: Promise<void>; resolve: () => void } | null } => ({ held: null })
)
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }
}))
vi.mock('../../notifications/push-registration', () => ({ attachPushRegistration: () => () => {} }))
vi.mock('./runtime-status-probe', () => ({ startRuntimeStatusProbe: () => () => {} }))
vi.mock('../../host-catalog/host-store', () => ({
  loadHosts: async () => {
    await catalog.held?.promise
    return [host]
  }
}))
vi.mock('../../diagnostics/connection/connection-revival-triggers', () => ({
  subscribeConnectionRevivalTriggers: () => () => {}
}))
vi.mock('./host-logical-client', async () => {
  const { wire } = await import('../../bots/test-support/host-bots-wire')
  return {
    openHostLogicalClient: (): RpcClient => {
      const link = wire()
      links.push(link)
      return link.client
    }
  }
})

let reconnect: ((hostId: string) => unknown) | null = null
let shown: RpcClient | null = null

function Screen() {
  shown = useHostClient('h').client
  reconnect = useForceReconnect()
  return null
}

let renderer: ReactTestRenderer | undefined
const KEY = hostBotsKey('h')

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  reconnect = null
  shown = null
  links.length = 0
  catalog.held = null
  resetHostBotsLifetimeForTest()
  vi.useRealTimers()
})

/** Starts a read of the host's bots through `client`, answering its status so its list goes out. */
async function startRead(client: RpcClient, link: ReturnType<typeof wire>) {
  const read = readHostBots(client, KEY)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  link.status.at(-1)?.resolve(statusReply())
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  // Wrapped: returned bare, the read itself would be awaited, and it answers only once the test does.
  return { read }
}

it("a forced reconnect ends the old client's reads before the replacement owns the host's", async () => {
  await act(async () => {
    renderer = create(createElement(RpcClientProvider, null, createElement(Screen)))
    await vi.advanceTimersByTimeAsync(0)
  })
  const old = shown
  if (!old) {
    throw new Error('no client opened')
  }
  const { read: landed } = await startRead(old, links[0])
  links[0].sent.at(-1)?.resolve(listReply('Old'))
  expect((await landed).kind).toBe('bots')
  expect(readHostBotsEntry(KEY)?.bots.map((bot) => bot.name)).toEqual(['Old'])
  const { read: oldRead } = await startRead(old, links[0])
  expect(links[0].sent.at(-1)?.method).toBe('bots.list')

  // The old client closes; the replacement waits on the host catalog, so nothing owns the host's reads yet.
  catalog.held = Promise.withResolvers<void>()
  await act(async () => {
    void reconnect?.('h')
    await vi.advanceTimersByTimeAsync(0)
  })
  // What it read goes with it: no screen shows the closed connection's answer as the host's.
  expect(readHostBotsEntry(KEY)).toBeNull()
  // Its list still out answers in that window: it publishes nothing.
  links[0].sent.at(-1)?.resolve(listReply('Old again'))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect((await oldRead).kind).not.toBe('bots')
  expect(readHostBotsEntry(KEY)).toBeNull()

  await act(async () => {
    catalog.held?.resolve()
    await vi.advanceTimersByTimeAsync(0)
  })
  const fresh = shown
  if (!fresh || fresh === old) {
    throw new Error('no replacement opened')
  }
  const { read: freshRead } = await startRead(fresh, links[1])
  links[1].sent.at(-1)?.resolve(listReply('New'))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect((await freshRead).kind).toBe('bots')
  expect(readHostBotsEntry(KEY)?.bots.map((bot) => bot.name)).toEqual(['New'])
})
