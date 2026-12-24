// A bot link's host wait, through its real hook: one route refusing a relay-paired host must not settle it
// while the other route can still answer; only a direct-only host's refusal settles before the deadline.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import type { MobileRelayEndpoint } from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type * as BotLinkHostReads from './bot-link-host-reads'
import {
  BOT_LINK_HOST_WAIT_MS,
  useBotLinkHostAnswers,
  type BotLinkHostAnswers
} from './use-bot-link-host-answers'

type Connection = { state: ConnectionState; pairingRejected: boolean }
type FakeHosts = {
  catalog: HostCatalogEntry[]
  connections: Map<string, Connection>
  listeners: Set<() => void>
  version: number
}

const fake = vi.hoisted<FakeHosts>(() => ({
  catalog: [],
  connections: new Map<string, Connection>(),
  listeners: new Set<() => void>(),
  version: 0
}))

vi.mock('../host-catalog/host-store', () => ({
  loadHostCatalog: async () => fake.catalog
}))

vi.mock('../transport/connection/use-all-host-clients', async () => {
  const { useMemo, useSyncExternalStore } = await import('react')
  const { createFakeRpcClient } =
    await import('../mobile-web-shell/test-support/bridge-host-test-fakes')
  // One client per host for the whole test, as a reused connection keeps it across route changes.
  const clients = new Map<string, RpcClient>()
  const clientOf = (hostId: string) => {
    if (!clients.has(hostId)) {
      clients.set(
        hostId,
        createFakeRpcClient({ getGeneration: () => 1, getLastConnectedAt: () => 1 })
      )
    }
    return clients.get(hostId)!
  }
  return {
    useAllHostClients: (hostIds: string[]) => {
      const version = useSyncExternalStore(
        (listener) => {
          fake.listeners.add(listener)
          return () => fake.listeners.delete(listener)
        },
        () => fake.version
      )
      return useMemo(
        () =>
          hostIds.flatMap((hostId) => {
            const connection = fake.connections.get(hostId)
            return connection ? [{ hostId, client: clientOf(hostId), ...connection }] : []
          }),
        [hostIds, version]
      )
    }
  }
})

vi.mock('./bot-link-host-reads', async (importActual) => ({
  ...(await importActual<typeof BotLinkHostReads>()),
  readBotLinkComputerAnswers: async (_client: RpcClient, pairedHostId: string) => [
    {
      key: `${pairedHostId}\nlocal`,
      pairedHostId,
      executionHost: 'local',
      answer: { kind: 'bots', bots: [{ id: `bot-of-${pairedHostId}` }] }
    }
  ]
}))

const RELAY: MobileRelayEndpoint = {
  v: 1,
  directorUrl: 'https://director.relay.example',
  cellUrl: 'https://cell.relay.example',
  assignmentEpoch: 1,
  relayHostId: 'AbCdEf0123_-xyZ9',
  e2eeFraming: 2
}

function entry(id: string, relayed: boolean): HostCatalogEntry {
  const profile = {
    id,
    name: id,
    endpoint: `ws://${id}`,
    deviceToken: 't',
    publicKeyB64: 'k',
    lastConnected: id === 'relayed' ? 2 : 1,
    ...(relayed ? { relay: RELAY } : {})
  }
  return { ...profile, credentialStatus: 'ready', profile }
}

let gate: BotLinkHostAnswers | null = null
let renderer: ReactTestRenderer | null = null

function Harness() {
  gate = useBotLinkHostAnswers()
  return null
}

async function connection(hostId: string, next: Connection): Promise<void> {
  await act(async () => {
    fake.connections.set(hostId, next)
    fake.version += 1
    for (const listener of fake.listeners) {
      listener()
    }
  })
}

async function mount(): Promise<void> {
  await act(async () => {
    renderer = create(createElement(Harness))
  })
}

async function elapse(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

const settled = () =>
  gate!.answers?.map(({ hostId, answer }) => [hostId.split('\n')[0], answer.kind]) ?? null

beforeEach(() => {
  vi.useFakeTimers()
  fake.catalog = [entry('relayed', true), entry('direct', false)]
  fake.connections = new Map([
    ['relayed', { state: 'reconnecting', pairingRejected: false }],
    ['direct', { state: 'reconnecting', pairingRejected: false }]
  ])
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  gate = null
  fake.listeners.clear()
  vi.useRealTimers()
})

it('reads a relay-paired host whose direct route connects after its relay refused the phone', async () => {
  await mount()
  // A reused client: relay's rejection lands while direct is still reconnecting.
  await connection('relayed', { state: 'reconnecting', pairingRejected: true })
  await elapse(1000)
  expect(settled()).toBeNull()
  await connection('relayed', { state: 'connected', pairingRejected: false })
  // The other host is still pending, so the link waits on it rather than settling.
  expect(settled()).toBeNull()
  await connection('direct', { state: 'connected', pairingRejected: false })
  expect(settled()).toEqual([
    ['relayed', 'bots'],
    ['direct', 'bots']
  ])
})

it('reads a relay-paired host that relay connects after its direct sign-in failed', async () => {
  fake.catalog = [entry('relayed', true)]
  await mount()
  await connection('relayed', { state: 'auth-failed', pairingRejected: false })
  await elapse(1000)
  expect(settled()).toBeNull()
  await connection('relayed', { state: 'connected', pairingRejected: false })
  expect(settled()).toEqual([['relayed', 'bots']])
})

it('settles a direct-only host as unreachable as soon as it refuses the phone', async () => {
  fake.catalog = [entry('direct', false)]
  await mount()
  await connection('direct', { state: 'auth-failed', pairingRejected: false })
  expect(settled()).toEqual([['direct', 'unreachable']])
})

it('reads a host whose profile lost its relay while the reused client still holds the relay rejection', async () => {
  fake.catalog = [entry('direct', false)]
  await mount()
  await connection('direct', { state: 'reconnecting', pairingRejected: true })
  expect(settled()).toBeNull()
  await connection('direct', { state: 'connected', pairingRejected: false })
  expect(settled()).toEqual([['direct', 'bots']])
})

it('leaves a relay-paired host both routes refused to the deadline', async () => {
  await mount()
  await connection('direct', { state: 'connected', pairingRejected: false })
  await connection('relayed', { state: 'auth-failed', pairingRejected: true })
  await elapse(BOT_LINK_HOST_WAIT_MS - 1)
  expect(settled()).toBeNull()
  await elapse(1)
  expect(settled()).toEqual([
    ['relayed', 'unreachable'],
    ['direct', 'bots']
  ])
})
