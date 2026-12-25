// @orca-isolated-worker -- vi.mock replaces the host records the service reads and writes.
// #78581: from another computer, Connect is the way back to a WSL host whose server crashed while its
// distro kept running. Real client Connect, socket, relay, phone gate and host service; the WSL side
// (whether the distro runs, and starting its server) is faked.
import '../../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type * as EnvironmentStore from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import type * as Environments from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  pairedRuntimeConnectionFromOffer,
  type PairedRuntimeConnection
} from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { toRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { defineMethod } from '../../../runtime/rpc/core'
import { STATUS_METHODS } from '../../../runtime/rpc/methods/host-management/status'
import { PAIRING_METHODS } from '../../../runtime/rpc/methods/pairing/pairing'
import { OrcaRuntimeRpcServer } from '../../../runtime/rpc/server/runtime-rpc'
import { pair } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-phone.test-fixture'
import type * as ConnectionRecord from '../../../wsl/host-lifecycle/wsl-host-connection-record'
import type {
  WslHostConnector,
  WslHostReachability
} from '../../../wsl/host-lifecycle/wsl-host-connector-contract'
import { phoneWakeFor, WslHostPhoneGate } from '../../../wsl/host-lifecycle/wsl-host-phone-reach'
import { WslHostService } from '../../../wsl/host-lifecycle/wsl-host-service'
import type { WslOrcadConnection } from '../../../wsl/orcad/wsl-orcad-connection-types'
import { callRelayedWslHost, connectRelayedWslHost } from './relayed-wsl-host-calls'
import { closeRelayedWslHostConnection } from './relayed-wsl-host-connection'
import {
  clearRelayedWslHostIdleMarksForTests,
  noteRelayedWslHostsListed
} from './relayed-wsl-host-idle-marks'

const HOST = 'wsl:ubuntu'
const TARGET = { pairedEnvironmentId: 'windows', hostEnvironmentId: HOST }
const { client } = vi.hoisted((): { client: { paired: PairedRuntimeConnection | null } } => ({
  client: { paired: null }
}))
const RECORD = {
  kind: 'wsl' as const,
  distro: 'Ubuntu',
  localPort: 1,
  remotePort: 2,
  environmentId: HOST,
  createdAt: 1
}

vi.mock('../../../wsl/host-lifecycle/wsl-host-connection-record', async (actual) => ({
  ...(await actual<typeof ConnectionRecord>()),
  saveWslHostConnection: async () => {},
  readWslHostRecordsQuietly: async () => [RECORD]
}))
vi.mock('../../../runtime/rpc/server/pairing/wsl-orcad-runtime-children', () => ({
  hostsRuntimeChildren: () => true
}))
vi.mock('../connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: () => ({
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
}))
vi.mock('../status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))
vi.mock(
  '../../../../shared/remote-runtime/host-store/runtime-environment-store',
  async (actual) => ({
    ...(await actual<typeof EnvironmentStore>()),
    resolveEnvironment: async (_path: string, id: string) => ({ id, name: 'Windows' })
  })
)
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<typeof Environments>()),
  getPreferredPairedRuntimeConnection: () => client.paired
}))

const userData = mkdtempSync(join(tmpdir(), 'orca-relayed-crash-connect-'))
setAppEnvironment({
  getPath: () => userData,
  getAppPath: () => userData,
  getVersion: () => '0.0.0',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function startServer(name: string) {
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath: mkdtempSync(join(tmpdir(), `orca-relayed-crash-connect-${name}-`)),
    methods: [
      ...STATUS_METHODS,
      ...PAIRING_METHODS,
      defineMethod({
        name: 'ui.get',
        permission: 'workspace',
        share: 'not-shared',
        params: null,
        handler: () => ({})
      })
    ],
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  cleanups.push(() => server.stop())
  return server
}

/** A laptop paired with a Windows desktop whose WSL host's server has crashed. */
async function laptopOfDesktopWithCrashedHost(distro: WslHostReachability) {
  let reachability: WslHostReachability = 'available'
  const service = new WslHostService({
    userDataPath: () => '/profile',
    isEnabled: () => true,
    hasServerFiles: () => true,
    publish: () => {},
    pairingChanged: () => {},
    ready: () => {},
    removed: () => {},
    deferUntilRunning: () => {},
    readDistroId: async () => 'guid',
    recheckStoppedDistros: async () => false
  })
  const ready = async () => {
    reachability = 'available'
    await service.handleConnectionChange('Ubuntu', null, { state: 'ready', census: null })
  }
  const connect = vi.fn(async () => {
    await ready()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service only stores it
    return {} as WslOrcadConnection
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a reconnect reads
  const connector = {
    get: () => null,
    isConnecting: () => false,
    isSettling: () => false,
    reachability: async () => reachability,
    connect
  } as unknown as WslHostConnector
  service.attach(connector)
  await ready()
  reachability = distro
  await service.handleConnectionChange('Ubuntu', null, {
    state: 'idle',
    terminals: 'unverifiable'
  })
  const gate = new WslHostPhoneGate({
    statuses: () => service.getStatuses(),
    records: () => [RECORD],
    connector,
    isEnabled: () => true,
    hasServerFiles: () => true,
    reconnectRequested: (id) => service.reconnectRequested(id)
  })
  const host = await startServer('wsl-host')
  const desktop = await startServer('windows-desktop')
  const hostPairing = pair(host, 'runtime', 'Windows desktop')
  desktop.setMobileDesktopRelayHosts({
    list: () => ({
      environments: [],
      statusByEnvironmentId: new Map(),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    }),
    isOwnWslHost: async (environmentId) => environmentId === HOST,
    resolve: async (environmentId, method, _signal, background, audience, personAsked) => {
      await gate.requireRunningWithoutStart(
        environmentId,
        phoneWakeFor(method, background),
        audience,
        personAsked
      )
      return { environmentId, fence: hostPairing.endpoint, pairing: hostPairing }
    },
    call: (_host, method, params) =>
      sendRemoteRuntimeRequestOnOwnSocket(
        pairedRuntimeConnectionFromOffer(hostPairing),
        method,
        params,
        5_000
      ),
    hostsBrowserPage: () => false,
    onEnvironmentRetired: () => () => {},
    onStatusChanged: () => () => {},
    watchChanges: () => ({ close: () => {}, current: () => true })
  })
  client.paired = pairedRuntimeConnectionFromOffer(pair(desktop, 'runtime', 'Laptop'))
  cleanups.push(() => closeRelayedWslHostConnection('windows'))
  return { connect }
}

it('brings a crashed host back on Connect, not on an ordinary click', async () => {
  const { connect } = await laptopOfDesktopWithCrashedHost('unreachable')
  // What a call sent just after a click carries: it may wake an idle host, no more.
  const clicked = await callRelayedWslHost('/data', TARGET, { method: 'ui.get', wake: true })
  expect(clicked).toMatchObject({ ok: false, error: { code: 'remote_runtime_unavailable' } })
  expect(connect).not.toHaveBeenCalled()

  await expect(connectRelayedWslHost('/data', TARGET, 5_000)).resolves.toMatchObject({ ok: true })
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', {
    noBoot: true,
    background: true,
    requireInstalled: true
  })
})

it('brings back a host last listed idle for the status read an explicit act sends first', async () => {
  const { connect } = await laptopOfDesktopWithCrashedHost('unreachable')
  cleanups.push(clearRelayedWslHostIdleMarksForTests)
  noteRelayedWslHostsListed('windows', [
    {
      environmentId: toRelayedWslHostEnvironmentId(TARGET),
      pairedEnvironmentId: 'windows',
      pairedName: 'Windows',
      label: 'Ubuntu',
      distro: 'Ubuntu',
      relay: 'unavailable',
      idle: true
    }
  ])
  await expect(
    callRelayedWslHost('/data', TARGET, { method: 'status.get', wake: true, personAsked: true })
  ).resolves.toMatchObject({ ok: true })
  expect(connect).toHaveBeenCalledOnce()
})

it('leaves a stopped distro stopped on Connect', async () => {
  const { connect } = await laptopOfDesktopWithCrashedHost('stopped')
  await expect(connectRelayedWslHost('/data', TARGET, 5_000)).resolves.toMatchObject({
    ok: false,
    error: { code: 'remote_runtime_unavailable' }
  })
  expect(connect).not.toHaveBeenCalled()
})
