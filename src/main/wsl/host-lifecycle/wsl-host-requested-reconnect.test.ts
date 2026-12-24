// @orca-isolated-worker -- vi.mock replaces the host records the service reads and writes.
// #78581: a WSL host's server crashed while its distro kept running, and nothing on the host was open
// on this computer, so no request ever brought it back. Real service and phone gate; fake WSL side.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'
import type { WslHostConnector, WslHostReachability } from './wsl-host-connector-contract'
import type * as ConnectionRecord from './wsl-host-connection-record'
import { noteWslHostIdleStop, withWslHostIdleStop } from './wsl-host-idle-stop'
import { phoneWakeFor, WslHostPhoneGate } from './wsl-host-phone-reach'
import { WslHostService } from './wsl-host-service'
import { OrcadLaunchBlockedError } from '../../managed-server/activation/orcad-launch-blocked'
import { setWslHostPhoneGate } from './wsl-host-service-instance'
import { WSL_HOST_RECONNECT_METHODS } from '../../runtime/rpc/methods/host-management/wsl-host-reconnect'
import {
  clearRuntimeEnvironmentManualDisconnect,
  markRuntimeEnvironmentManuallyDisconnected
} from '../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'

const store = vi.hoisted((): { records: WslHostDeploymentRecord[] } => ({ records: [] }))
vi.mock('./wsl-host-connection-record', async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectionRecord>()),
  saveWslHostConnection: async () => {},
  readWslHostRecordsQuietly: async () => store.records
}))
vi.mock('../../ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))

const NO_BOOT = { noBoot: true, background: true, requireInstalled: true }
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

it('reconnects for a relayed request a person made, without booting or installing', async () => {
  const { connect, distro, relayed } = await crashedHost()
  await relayed(true)
  expect(connect.mock.calls).toEqual([[distro, NO_BOOT]])
})

it('leaves the host down for untagged requests, polls and streams that follow it', async () => {
  const { connect, relayed } = await crashedHost()
  await expect(relayed(false)).rejects.toMatchObject(UNAVAILABLE)
  await expect(relayed(true, 'repo.list', true)).rejects.toMatchObject(UNAVAILABLE)
  await expect(relayed(true, 'agentSession.subscribeStatus')).rejects.toMatchObject(UNAVAILABLE)
  expect(connect).not.toHaveBeenCalled()
})

it('reconnects a host with nothing open here only for an explicit act', async () => {
  const { connect, created, distro, environmentId } = await crashedHost()
  // What a poll, an automatic project move, automation enable and orchestration send.
  await expect(created.ensureForRuntimeCall(environmentId)).rejects.toThrow()
  await expect(
    created.ensureForRuntimeCall(environmentId, undefined, true, true, true)
  ).rejects.toThrow()
  // `wake` alone is also what a click elsewhere on the host's workspace sends.
  await expect(created.ensureForRuntimeCall(environmentId, undefined, true)).rejects.toThrow()
  expect(connect).not.toHaveBeenCalled()
  await created.ensureForRuntimeCall(environmentId, undefined, true, false, true)
  expect(connect.mock.calls).toEqual([[distro, NO_BOOT]])
})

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

it('never reconnects a host waiting on the user’s Update, or one Orca stopped idle', async () => {
  const pending = await crashedHost()
  await pending.created.handleConnectionChange(pending.distro, null, {
    state: 'failed',
    reason: 'x',
    terminals: 'unverifiable',
    deferredUpdate: { candidateVersion: '2', code: 'live', reason: 'x', forceable: true }
  })
  await expect(pending.relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  expect(pending.connect).not.toHaveBeenCalled()

  const idle = await crashedHost()
  noteWslHostIdleStop(idle.environmentId)
  await expect(idle.created.reconnectRequested(idle.environmentId)).resolves.toBe(false)
  expect(idle.connect).not.toHaveBeenCalled()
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

it('does not count a crash during the connect as a stable run', async () => {
  const { connect, crash, relayed } = await crashedHost()
  connect.mockImplementation(async () => {
    await crash()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service only stores it
    return {} as WslOrcadConnection
  })
  for (let request = 0; request < 5; request += 1) {
    await expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
  }
  expect(connect).toHaveBeenCalledTimes(3)
})

it('answers a request within 20 s while a slow connect goes on', async () => {
  const { connect, ready, relayed } = await crashedHost()
  const slow = Promise.withResolvers<void>()
  connect.mockImplementationOnce(async () => {
    await slow.promise
    await ready()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service only stores it
    return {} as WslOrcadConnection
  })
  const refused = expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  await vi.advanceTimersByTimeAsync(20_000)
  await refused
  slow.resolve()
  await vi.waitFor(() => relayed(true))
  expect(connect).toHaveBeenCalledOnce()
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

// QA on Windows: a command right after the server died was refused for the 7 s liveness took to settle.
it('waits while liveness decides whether the distro stopped, then reconnects a running one', async () => {
  const { connect, distro, relayed, wsl } = await crashedHost()
  wsl.settling = true
  const asked = relayed(true)
  await vi.advanceTimersByTimeAsync(7_000)
  expect(connect).not.toHaveBeenCalled()
  wsl.settling = false
  await vi.advanceTimersByTimeAsync(200)
  await asked
  expect(connect.mock.calls).toEqual([[distro, NO_BOOT]])
})

it('never boots a distro found stopped once liveness settles', async () => {
  const { connect, relayed, wsl } = await crashedHost()
  wsl.settling = true
  const refused = expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  await vi.advanceTimersByTimeAsync(7_000)
  wsl.reachability = 'stopped'
  wsl.settling = false
  await vi.advanceTimersByTimeAsync(200)
  await refused
  expect(connect).not.toHaveBeenCalled()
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

it('gives up on a recovery that outlasts the request', async () => {
  const { connect, relayed, wsl } = await crashedHost()
  wsl.settling = true
  const refused = expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  await vi.advanceTimersByTimeAsync(20_000)
  await refused
  wsl.settling = false
  await vi.advanceTimersByTimeAsync(5_000)
  expect(connect).not.toHaveBeenCalled()
})

it('counts no stable run for a server that never answered but is shown ready', async () => {
  const { connect, crash, ready, relayed, wsl } = await crashedHost()
  connect.mockImplementation(async () => {
    await ready()
    wsl.reachability = 'unreachable'
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service only stores it
    return {} as WslOrcadConnection
  })
  for (let request = 0; request < 12; request += 1) {
    await expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    if (request % 2) {
      await crash()
    }
  }
  expect(connect).toHaveBeenCalledTimes(3)
})

it('counts no stable run once a check finds the server gone while it is shown ready', async () => {
  const { connect, crash, relayed, wsl } = await crashedHost()
  for (let request = 0; request < 3; request += 1) {
    await relayed(true)
    wsl.reachability = 'unreachable'
    await vi.advanceTimersByTimeAsync(5 * 60_000)
  }
  await expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  // The status catches up only now.
  await crash()
  await expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
  expect(connect).toHaveBeenCalledTimes(3)
})

it('spends no attempt on a launch refused before it started, and spaces those out', async () => {
  const { connect, relayed } = await crashedHost()
  const reconnects = connect.getMockImplementation()!
  connect.mockRejectedValue(new OrcadLaunchBlockedError('S2', false))
  for (let request = 0; request < 5; request += 1) {
    await expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
    // A tight repeat reaches no launch check.
    await expect(relayed(true)).rejects.toMatchObject(UNAVAILABLE)
    expect(connect).toHaveBeenCalledTimes(request + 1)
    await vi.advanceTimersByTimeAsync(30_000)
  }
  connect.mockImplementation(reconnects)
  await relayed(true)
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

it('reconnects a host Orca stopped idle for this computer’s CLI only while its distro runs', async () => {
  const { connect, distro, environmentId, gate, relayed, wsl } = await crashedHost()
  setWslHostPhoneGate(gate)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads no context.
  const ask = async () => WSL_HOST_RECONNECT_METHODS[0]!.handler({ environmentId }, {} as never)
  try {
    noteWslHostIdleStop(environmentId)
    for (const reachability of ['stopped', 'unavailable'] as const) {
      wsl.reachability = reachability
      await expect(ask()).rejects.toMatchObject(UNAVAILABLE)
    }
    expect(connect).not.toHaveBeenCalled()
    // The old server may still answer while it exits.
    for (const reachability of ['unreachable', 'available'] as const) {
      noteWslHostIdleStop(environmentId)
      wsl.reachability = reachability
      await expect(ask()).resolves.toEqual({ reconnected: true })
      expect(connect.mock.calls).toEqual([[distro, NO_BOOT]])
      connect.mockClear()
    }
    // A paired computer's own command still wakes the host, booting it if needed.
    noteWslHostIdleStop(environmentId)
    wsl.reachability = 'stopped'
    await relayed(true)
    expect(connect.mock.calls).toEqual([[distro]])
  } finally {
    setWslHostPhoneGate(null)
  }
})

it('never reconnects a host Orca stopped idle for a poll or a repeated status read', async () => {
  const { connect, distro, environmentId, relayed } = await crashedHost()
  noteWslHostIdleStop(environmentId)
  await expect(relayed(true, 'repo.list', true)).rejects.toMatchObject(UNAVAILABLE)
  expect(connect).not.toHaveBeenCalled()
  // The first status read may wake the host; one soon after must leave it asleep.
  await relayed(true, 'status.get')
  noteWslHostIdleStop(environmentId)
  await expect(relayed(true, 'status.get')).rejects.toMatchObject(UNAVAILABLE)
  expect(connect.mock.calls).toEqual([[distro]])
})

it('reconnects for this computer’s CLI within the same limits, unless the user disconnected it', async () => {
  const { connect, crash, distro, environmentId, gate, relayed } = await crashedHost()
  setWslHostPhoneGate(gate)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads no context.
  const ask = async () => WSL_HOST_RECONNECT_METHODS[0]!.handler({ environmentId }, {} as never)
  try {
    markRuntimeEnvironmentManuallyDisconnected(environmentId)
    await expect(ask()).resolves.toEqual({ reconnected: false })
    expect(connect).not.toHaveBeenCalled()
    clearRuntimeEnvironmentManualDisconnect(environmentId)
    await expect(ask()).resolves.toEqual({ reconnected: true })
    expect(connect.mock.calls).toEqual([[distro, NO_BOOT]])
    await crash()
    await relayed(true)
    await crash()
    await ask()
    await crash()
    await expect(ask()).rejects.toMatchObject(UNAVAILABLE)
    expect(connect).toHaveBeenCalledTimes(3)
  } finally {
    setWslHostPhoneGate(null)
  }
})
