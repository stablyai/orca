import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConnectionState } from './connection-state'
import {
  hostStatusGatesFromStatus,
  useHostStatusGates,
  type HostStatusGates
} from './host-status-gates'
import { provenHostStatus } from './proven-host-status'
import { readConnectionStatusProbe, readRuntimeStatusProbe } from './runtime-status-probe'
import { readHostStatusReply } from '../../query/host-status-query'
import type { HostStatusReply } from '../hosts/host-status-reply-schema'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'

const recordHostDescriptorFromStatus = vi.fn()
vi.mock('../../host-descriptors/host-app-version-store', () => ({
  recordHostAppVersion: () => Promise.resolve()
}))
vi.mock('../../host-descriptors/host-descriptor-recorder', () => ({
  recordHostDescriptorFromStatus: (...args: unknown[]) => recordHostDescriptorFromStatus(...args)
}))

const SEEDED_STATUS: HostStatusReply = {
  protocolVersion: 2,
  minCompatibleMobileVersion: 1,
  appVersion: '1.0.0',
  capabilities: ['seed.cap'],
  hostPlatform: 'win32',
  hostDescriptor: { installationId: 'install-1' },
  remoteUpdateSupport: { installMode: 'auto', automatic: true, reason: 'supported' },
  agentSessionsHidden: true,
  runtimeId: 'rt-seed-1'
}

const FRESH_STATUS: HostStatusReply = {
  protocolVersion: 2,
  minCompatibleMobileVersion: 1,
  appVersion: '1.1.0',
  capabilities: ['fresh.cap']
}

beforeEach(() => {
  recordHostDescriptorFromStatus.mockClear()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('skips mount status.get for a complete fresh shell seed, records descriptors even without machineName, re-reads on reconnect, and ignores later init churn', async () => {
  let state: ConnectionState = 'connected'
  let connectedAt = 1_000
  let shellStatus: HostStatusReply = { ...SEEDED_STATUS }
  const client = {
    ...createFakeRpcClient({
      getState: () => state,
      getLastConnectedAt: () => connectedAt,
      getGeneration: () => 1
    }),
    getShellHostStatus: () => shellStatus,
    isShellHostStatusComplete: () => true
  }
  let latest: HostStatusGates | null = null

  function Probe(props: {
    connState: ConnectionState
    initEpoch: number
    boundClient?: typeof client | null
  }) {
    void props.initEpoch
    latest = useHostStatusGates({
      hostId: 'host-1',
      client: props.boundClient === undefined ? client : props.boundClient,
      connState: props.connState
    })
    return null
  }

  let renderer!: ReactTestRenderer
  const flush = (fn: () => void) =>
    act(async () => {
      fn()
      await Promise.resolve()
    })
  const render = (
    connState: ConnectionState,
    initEpoch: number,
    boundClient?: typeof client | null
  ) => flush(() => renderer.update(createElement(Probe, { connState, initEpoch, boundClient })))

  // Mirror useHostClient: first render has client: null before acquisition in effect.
  await flush(() => {
    renderer = create(
      createElement(Probe, { connState: 'connected', initEpoch: 0, boundClient: null })
    )
  })
  await render('connected', 0)

  expect(client.requests).toHaveLength(0)
  expect(recordHostDescriptorFromStatus).toHaveBeenCalledTimes(1)
  expect(readRuntimeStatusProbe(client)).toMatchObject({ capabilities: ['seed.cap'] })
  expect(readConnectionStatusProbe(client)).toMatchObject({ capabilities: ['seed.cap'] })
  await expect(readHostStatusReply(client)).resolves.toMatchObject({
    ok: true,
    _meta: { runtimeId: 'rt-seed-1' }
  })
  expect(client.requests).toHaveLength(0)
  expect(latest).toMatchObject({
    statusPending: false,
    statusReadable: true,
    statusRefreshed: true,
    hostCapabilities: ['seed.cap'],
    desktopAppVersion: '1.0.0',
    hostPlatform: 'win32',
    hostInstallationId: 'install-1',
    hostUpdateSupport: { installMode: 'auto', automatic: true, reason: 'supported' },
    agentSessionsHidden: true
  })

  // Disconnect then reconnect: proven seeded capabilities survive the drop while reconnect status.get runs.
  state = 'reconnecting'
  await render('reconnecting', 1)
  expect(client.requests).toHaveLength(0)
  expect(latest).toMatchObject({
    statusPending: false,
    statusReadable: true,
    hostCapabilities: ['seed.cap'],
    hostPlatform: 'win32'
  })

  state = 'connected'
  connectedAt = 2_000
  await render('connected', 2)
  expect(client.requests).toHaveLength(1)
  expect(client.requests[0]!.method).toBe('status.get')
  expect(latest).toMatchObject({
    statusPending: true,
    statusReadable: true,
    hostCapabilities: ['seed.cap']
  })

  // First reconnect attempt fails transiently (`settleClosed` clears `unverified`): retry must survive and statusRefreshed stays unset.
  await flush(() => client.requests[0]!.reject(new Error('timeout')))
  expect(latest).toMatchObject({ statusPending: false, statusReadable: false })
  expect(latest).not.toHaveProperty('statusRefreshed')

  await flush(() => vi.advanceTimersByTime(1_000))
  expect(client.requests).toHaveLength(2)

  await flush(() => client.requests[1]!.resolve(rpcSuccess('r-2', FRESH_STATUS)))
  expect(latest).toMatchObject({
    statusPending: false,
    statusReadable: true,
    statusRefreshed: true,
    hostCapabilities: ['fresh.cap'],
    desktopAppVersion: '1.1.0'
  })

  // Subsequent init frames carry fresh hostStatus objects and must NOT re-trigger status.get.
  shellStatus = { ...SEEDED_STATUS }
  await render('connected', 3)
  shellStatus = { ...SEEDED_STATUS }
  await render('connected', 4)
  expect(client.requests).toHaveLength(2)

  await flush(() => renderer.unmount())
})

it('still runs mount status.get when seeded by an N-1 shell or unrefreshed status without hostStatusComplete', async () => {
  const partialSeed = provenHostStatus({
    ...hostStatusGatesFromStatus(SEEDED_STATUS),
    statusPending: false
  })!
  const client = {
    ...createFakeRpcClient({
      getState: () => 'connected',
      getLastConnectedAt: () => 1_000,
      getGeneration: () => 1
    }),
    getShellHostStatus: () => partialSeed
  }
  let latest: HostStatusGates | null = null

  function Probe() {
    latest = useHostStatusGates({ hostId: 'host-1', client, connState: 'connected' })
    return null
  }

  let renderer!: ReactTestRenderer
  await act(async () => {
    renderer = create(createElement(Probe))
  })

  // First paint uses seed immediately, while mount still fetches full live status without wiping descriptors.
  expect(latest).toMatchObject({ statusPending: false, hostCapabilities: ['seed.cap'] })
  expect(recordHostDescriptorFromStatus).not.toHaveBeenCalled()
  expect(client.requests).toHaveLength(1)
  expect(client.requests[0]!.method).toBe('status.get')

  await act(async () => {
    client.requests[0]!.resolve(rpcSuccess('r-3', FRESH_STATUS))
    await Promise.resolve()
  })
  expect(latest).toMatchObject({
    statusPending: false,
    statusReadable: true,
    statusRefreshed: true,
    hostCapabilities: ['fresh.cap']
  })

  await act(async () => {
    renderer.unmount()
  })
})
