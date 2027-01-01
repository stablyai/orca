// @orca-isolated-worker -- vi.mock replaces the host records the service reads and writes.
// #78581: a WSL host's server crashed while its distro kept running, and nothing on the host was open
// on this computer, so no request ever brought it back. Real service and phone gate; fake WSL side.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslOrcadConnection } from '../../orcad/connection/wsl-orcad-connection-types'
import type { WslHostConnector, WslHostReachability } from './wsl-host-connector-contract'
import type * as ConnectionRecord from './wsl-host-connection-record'
import { noteWslHostIdleStop, withWslHostIdleStop } from '../wsl-host-idle-stop'
import { phoneWakeFor, WslHostPhoneGate } from './wsl-host-phone-reach'
import { WslHostService } from '../wsl-host-service'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { isRecoverableRemoteRuntimeConnectionError } from '#shared/remote-runtime/remote-runtime-client-error-classification'
import {
  clearRuntimeEnvironmentManualDisconnect,
  markRuntimeEnvironmentManuallyDisconnected
} from '../../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../../../runtime/rpc/methods/host-management/wsl-host-reconnect'

const store = vi.hoisted((): { records: WslHostDeploymentRecord[] } => ({ records: [] }))
vi.mock('./wsl-host-connection-record', async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectionRecord>()),
  saveWslHostConnection: async () => {},
  readWslHostRecordsQuietly: async () => store.records
}))
vi.mock('../../../runtime/environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))
let next = 0

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function crashedHost(extra: Partial<WslHostDeploymentRecord> = {}) {
  const distro = `Ubuntu-${++next}`
  const environmentId = `wsl:ubuntu-${next}`
  store.records = [
    { kind: 'wsl', distro, localPort: 1, remotePort: 2, environmentId, createdAt: 1, ...extra }
  ]
  const wsl: {
    reachability: WslHostReachability
    enabled: boolean
    connecting: boolean
    settling: boolean
    /** Holds a reachability read until it settles. */
    reading: Promise<void> | null
  } = {
    reachability: 'available',
    connecting: false,
    settling: false,
    reading: null,
    enabled: true
  }
  const created = new WslHostService({
    userDataPath: () => '/profile',
    isEnabled: () => wsl.enabled,
    hasServerFiles: () => true,
    publish: () => {},
    pairingChanged: () => {},
    ready: () => {},
    removed: () => {},
    deferUntilRunning: () => {},
    readDistroId: async () => 'guid-now',
    recheckStoppedDistros: async () => false
  })
  const ready = async () => {
    wsl.reachability = 'available'
    const status = withWslHostIdleStop(distro, null, { state: 'ready', census: null })
    await created.handleConnectionChange(distro, null, status)
  }
  const crash = async () => {
    wsl.reachability = 'unreachable'
    await created.handleConnectionChange(distro, null, { state: 'idle', terminals: 'unverifiable' })
  }
  const connect = vi.fn(async () => {
    await ready()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service only stores it
    return {} as WslOrcadConnection
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a reconnect reads
  const connector = {
    get: () => null,
    isConnecting: () => wsl.connecting,
    isSettling: () => wsl.settling,
    reachability: async () => {
      const seen = wsl.reachability
      await wsl.reading
      return seen
    },
    connect
  } as unknown as WslHostConnector
  created.attach(connector)
  const gate = new WslHostPhoneGate({
    statuses: () => created.getStatuses(),
    records: () => store.records,
    connector,
    isEnabled: () => wsl.enabled,
    hasServerFiles: () => true,
    wakeIdleStopped: async (id) => {
      await created.ensureForRuntimeCall(id, () => true, true)
      return true
    },
    reconnectRequested: (id, evenIdleStopped) => created.reconnectRequested(id, evenIdleStopped)
  })
  const relayed = (personAsked: boolean, method = 'repo.list', background = false) =>
    gate.requireRunningWithoutStart(
      environmentId,
      phoneWakeFor(method, background),
      'computer',
      personAsked
    )
  await ready()
  await crash()
  return { created, connect, crash, ready, distro, environmentId, gate, relayed, wsl }
}

const UNAVAILABLE = { code: 'remote_runtime_unavailable' }

it.each<[string, Partial<WslHostDeploymentRecord>]>([
  ['a Remove is pending', { pendingStop: { since: 1, reason: 'live', verdict: 'live' } }],
  ['connect on launch is off', { connectOnLaunch: false }],
  ['the distro was replaced', { distroId: 'guid-before' }]
])('never reconnects while %s', async (_why, extra) => {
  const { connect, created, environmentId, relayed } = await crashedHost(extra)
  await expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  await expect(created.reconnectRequested(environmentId)).resolves.toBe(false)
  expect(connect).not.toHaveBeenCalled()
})

it('never reconnects a stopped distro, an unreadable one, or with WSL hosts off', async () => {
  const { connect, relayed, wsl } = await crashedHost()
  for (const reachability of ['stopped', 'unavailable'] as const) {
    wsl.reachability = reachability
    await expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  }
  wsl.reachability = 'unreachable'
  wsl.enabled = false
  await expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  expect(connect).not.toHaveBeenCalled()
})

it('waits for a connect already running and answers from it, never starting another', async () => {
  const { connect, created, environmentId, ready, relayed, wsl } = await crashedHost()
  const update = Promise.withResolvers<void>()
  connect.mockImplementationOnce(async () => {
    await update.promise
    await ready()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service only stores it
    return {} as WslOrcadConnection
  })
  const updating = created.connect(environmentId, { intent: 'update' })
  const asked = relayed(true)
  await vi.advanceTimersByTimeAsync(5_000)
  update.resolve()
  await updating
  await vi.advanceTimersByTimeAsync(200)
  await asked
  expect(connect).toHaveBeenCalledOnce()

  // One the service did not start, such as liveness's own, which fails.
  wsl.reachability = 'unreachable'
  wsl.connecting = true
  const refused = expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  await vi.advanceTimersByTimeAsync(3_000)
  wsl.connecting = false
  await vi.advanceTimersByTimeAsync(200)
  await refused
  expect(connect).toHaveBeenCalledOnce()
})

it('refuses a terminal that asks before its window reports open work so that it asks again', async () => {
  const { connect, created, environmentId } = await crashedHost()
  const early: unknown = await created.ensureForRuntimeCall(environmentId).catch((e: unknown) => e)
  if (!(early instanceof RemoteRuntimeClientError)) {
    throw new Error('expected a coded refusal')
  }
  expect(isRecoverableRemoteRuntimeConnectionError(early)).toBe(true)
  // A stream's refusal crosses IPC as text only.
  expect(isRecoverableRemoteRuntimeConnectionError({ message: early.message })).toBe(true)
  expect(connect).not.toHaveBeenCalled()

  created.setVisibleWork([environmentId])
  await created.ensureForRuntimeCall(environmentId)
  expect(connect).toHaveBeenCalledOnce()
})

it('makes one attempt for concurrent requests', async () => {
  const { connect, relayed } = await crashedHost()
  await Promise.all([relayed(true), relayed(true), relayed(true)])
  expect(connect).toHaveBeenCalledOnce()
})

it('stops relaunching a crashing server until it runs a minute or the user connects it', async () => {
  const { connect, crash, created, environmentId, relayed } = await crashedHost()
  const askThenCrash = async (ranForMs: number) => {
    await relayed(true)
    await vi.advanceTimersByTimeAsync(ranForMs)
    await crash()
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await askThenCrash(59_000)
  }
  await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
  await expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  expect(connect).toHaveBeenCalledTimes(3)

  // The user's Connect here, then a crash: requests may try again.
  await created.connect(environmentId)
  await crash()
  await askThenCrash(1_000)
  await askThenCrash(1_000)
  await askThenCrash(60_000)
  // That last run was stable, so the count started over.
  await relayed(true)
  expect(connect).toHaveBeenCalledTimes(8)
})

it.each<[string, (host: Awaited<ReturnType<typeof crashedHost>>) => void]>([
  ['a Disconnect', (host) => markRuntimeEnvironmentManuallyDisconnected(host.environmentId)],
  [
    'a Remove',
    () => {
      const pendingStop = { since: 1, reason: 'live', verdict: 'live' as const }
      store.records = store.records.map((record) => ({ ...record, pendingStop }))
    }
  ]
])('starts nothing when %s lands while the host is being checked', async (_what, land) => {
  const host = await crashedHost()
  const read = Promise.withResolvers<void>()
  host.wsl.reading = read.promise
  const asked = host.created.reconnectRequested(host.environmentId)
  await vi.advanceTimersByTimeAsync(0)
  land(host)
  read.resolve()
  await expect(asked).resolves.toBe(false)
  expect(host.connect).not.toHaveBeenCalled()
  clearRuntimeEnvironmentManualDisconnect(host.environmentId)
})

it('stops waiting for a recovery at once when the user disconnects, even if they reconnect', async () => {
  const { connect, created, environmentId, wsl } = await crashedHost()
  wsl.settling = true
  const asked = created.reconnectRequested(environmentId)
  await vi.advanceTimersByTimeAsync(1_000)
  markRuntimeEnvironmentManuallyDisconnected(environmentId)
  clearRuntimeEnvironmentManualDisconnect(environmentId)
  await vi.advanceTimersByTimeAsync(100)
  await expect(asked).resolves.toBe(false)
  expect(connect).not.toHaveBeenCalled()
})

it('drops an attempt that hangs once the user connects, and never connects for it later', async () => {
  const { connect, crash, created, environmentId, relayed, wsl } = await crashedHost()
  const read = Promise.withResolvers<void>()
  wsl.reading = read.promise
  const hung = created.reconnectRequested(environmentId)
  await vi.advanceTimersByTimeAsync(0)
  wsl.reading = null
  await created.connect(environmentId)
  await crash()
  await relayed(true)
  expect(connect).toHaveBeenCalledTimes(2)
  await crash()
  read.resolve()
  await expect(hung).resolves.toBe(false)
  expect(connect).toHaveBeenCalledTimes(2)
})

it('wakes a host Orca stopped idle for a workspace switch, never for one Orca opened itself', async () => {
  const { connect, created, distro, environmentId } = await crashedHost()
  noteWslHostIdleStop(environmentId)
  withWslHostIdleStop(distro, null, { state: 'idle', terminals: 'unverifiable' })
  await created.focusHost(environmentId, true)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(connect).not.toHaveBeenCalled()

  await created.focusHost(environmentId)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(connect).toHaveBeenCalledOnce()
})
