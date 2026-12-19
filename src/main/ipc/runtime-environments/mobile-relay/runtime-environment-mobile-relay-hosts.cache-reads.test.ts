// QA: a WSL host Orca stopped idle was relaunched without anyone asking. This desktop's own reads of
// its paired servers (the project catalog cache, the sidebar's server rows) run on contact, ready or
// a change, never because a person asked: they prepare the host as background, which never wakes
// it (phoneWakeFor, pinned in runtime-environment-managed-tunnel.phone-wake.test.ts).
import { beforeEach, expect, it, vi } from 'vitest'
import { phoneWakeFor } from '../../../wsl/host-lifecycle/wsl-host-phone-reach'

const mocks = vi.hoisted(() => ({
  prepared: new Array<{ method: string; preparation: { background?: boolean } | undefined }>()
}))

vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  prepareManagedRuntimeRequest: async (
    _userDataPath: string,
    _id: string,
    preparation: { background?: boolean } | undefined,
    method: string
  ) => {
    mocks.prepared.push({ method, preparation })
    // The host is asleep: whatever was asked, nothing is served.
    throw new Error('asleep')
  }
}))
vi.mock(
  '../../../../shared/remote-runtime/host-store/runtime-environment-store',
  async (actual) => ({
    ...(await actual<object>()),
    resolveEnvironment: async (_userDataPath: string, id: string) => ({
      id,
      name: id,
      pairingRevision: 1,
      runtimeId: 'bots1'
    })
  })
)
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://127.0.0.1:1' })
}))
vi.mock('./relayable-runtime-environments', () => ({
  findRelayableEnvironment: async (_userDataPath: string, id: string) => ({
    environment: { id },
    reach: 'ready'
  }),
  listRelayableEnvironments: async () => []
}))
vi.mock('../catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => '/tmp/orca-relay-hosts-test'
}))

import { createRuntimeEnvironmentMobileRelayHosts } from './runtime-environment-mobile-relay-hosts'
import { fetchPairedServerCatalog } from '../../../runtime/mobile-desktop-relay/mobile-relay-server-catalog-cache'
import { fetchPairedServerEntry } from '../../../runtime/sidebar-inputs/workspace-rows/paired-server-rows-fetch'
import { newPairedServerEntry } from '../../../runtime/sidebar-inputs/workspace-rows/paired-server-rows-state'
import { ServerReadsInParts } from '../../../runtime/mobile-desktop-relay/server-reads-in-parts'

const identity = { pairingRevision: 1, runtimeId: 'bots1' }

beforeEach(() => {
  mocks.prepared.length = 0
})

function expectNoWake(): void {
  expect(mocks.prepared.length).toBeGreaterThan(0)
  for (const { method, preparation } of mocks.prepared) {
    expect(preparation, method).toMatchObject({ wslStart: 'never', background: true })
    expect(phoneWakeFor(method, preparation?.background === true), method).toBe('never')
  }
}

it('reads the project catalog of an idle-stopped host without waking it', async () => {
  const hosts = createRuntimeEnvironmentMobileRelayHosts()
  await fetchPairedServerCatalog(
    hosts,
    {
      hostId: 'runtime:wsl-1',
      label: 'bots1',
      health: 'available',
      relay: 'ready',
      environmentId: 'wsl-1',
      identity
    },
    null,
    new AbortController()
  )
  expectNoWake()
})

it('reads the sidebar rows and catalog of an idle-stopped host without waking it', async () => {
  const hosts = createRuntimeEnvironmentMobileRelayHosts()
  const entry = newPairedServerEntry('wsl-1', 'fence', identity)
  await fetchPairedServerEntry({
    hosts,
    reads: new ServerReadsInParts(),
    entry,
    isCurrent: () => true,
    bumpRevision: () => {},
    unconfirm: () => {}
  })
  expectNoWake()
  expect(mocks.prepared.map((read) => read.method)).toEqual(
    expect.arrayContaining(['rpc.callInParts', 'repo.list'])
  )
})

it('still prepares a client’s own relayed call as one that may wake the host', async () => {
  const hosts = createRuntimeEnvironmentMobileRelayHosts()
  await hosts.call({ environmentId: 'wsl-1' }, 'repo.list', undefined).catch(() => null)
  expect(mocks.prepared.at(-1)?.preparation).not.toHaveProperty('background')
  expect(phoneWakeFor('repo.list', false)).toBe('call')
})
