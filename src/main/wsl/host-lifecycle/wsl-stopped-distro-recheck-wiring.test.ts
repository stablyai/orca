import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import {
  deferUntilWslDistroRunning,
  noteWslDistroMayHaveStopped,
  readSettledConfirmedRunningWslDistros
} from '../discovery/wsl-background-distro-gate'
import { startWslHostServiceThenLaunchConnect } from '../../ipc/wsl/wsl-host-launch-wiring'
import type { WslHostService } from './wsl-host-service'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { ensureWslHostForRuntimeCall, type WslHostRuntimeCallPort } from './wsl-host-runtime-call'
import { connectWslHostsAtLaunch } from './wsl-host-launch-connect'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  awaitsWslDistroStart,
  createWslFocusRecheck,
  createWslStoppedDistroRecheck,
  WSL_STOPPED_DISTRO_RECHECK_MS
} from './wsl-stopped-distro-recheck'

const { app } = vi.hoisted(() => {
  const listeners: (() => void)[] = []
  return {
    app: {
      listeners,
      on: (_event: string, listener: () => void) => listeners.push(listener),
      focus: () => listeners.forEach((listener) => listener())
    }
  }
})
vi.mock('electron', () => ({ app, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../../startup/main-window/first-window-deferral', () => ({
  runAfterFirstWindowShown: vi.fn()
}))
vi.mock('./wsl-host-e2e-fake-connector', () => ({ readFakeWslHostsConfig: () => null }))
// The launch connect checks the pairing still names a WSL host; this one does.
vi.mock(
  '../../../shared/remote-runtime/host-store/runtime-environment-store',
  async (original) => ({
    ...(await original<object>()),
    resolveEnvironment: vi.fn(async (_userDataPath: string, environmentId: string) => ({
      orcadDeployment: { kind: 'wsl', distro: environmentId.replace(/^env-/, '') }
    }))
  })
)
vi.mock('@orca/process-host', () => ({ runProcess: vi.fn(), runProcessSync: vi.fn() }))
vi.mock('../discovery/wsl-installation', () => ({
  peekWslInstallation: vi.fn(() => 'present'),
  peekWslInstallationAndRefreshIfDue: vi.fn(() => 'present'),
  readWslInstallation: vi.fn(async () => 'present')
}))
vi.mock('../discovery/wsl-discovery-change', () => ({ notifyWslDiscoveryChanged: vi.fn() }))

let running: string[] = []
let runningReads = 0

beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  running = []
  runningReads = 0
  app.listeners.length = 0
  vi.mocked(runProcess).mockImplementation(async (spec) => {
    const args = spec.args ?? []
    runningReads += args.includes('--running') ? 1 : 0
    const listed = args.includes('--running')
      ? running
      : ['Ubuntu', 'Debian', 'Alpine', 'Fedora', 'Kali', 'Arch', 'Mint']
    const bytes = Buffer.from(listed.map((distro) => `${distro}\r\n`).join(''), 'utf16le')
    return { code: 0, signal: null, stdout: '', stdoutBytes: bytes, stderr: '', timedOut: false }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function hostPort(distro: string, options: { enabled?: boolean; ready?: number } = {}) {
  const connector = {
    // Like the real cold probe: the settled running list decides stopped versus not yet connected.
    reachability: vi.fn(async (name: string) => {
      const read = await readSettledConfirmedRunningWslDistros(name)
      return read.status === 'confirmed' && !read.distros.includes(name) ? 'stopped' : 'unreachable'
    }),
    connect: vi.fn(async () => null),
    isSettling: () => false,
    get: () => null
  }
  const deps: WslHostServiceDependencies = {
    userDataPath: () => '/nonexistent',
    isEnabled: () => options.enabled ?? true,
    hasServerFiles: () => true,
    publish: vi.fn(),
    pairingChanged: vi.fn(),
    ready: vi.fn(),
    removed: vi.fn(),
    recheckStoppedDistros: createWslStoppedDistroRecheck()
  }
  const port: WslHostRuntimeCallPort = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the call reads only the id and distro.
    record: { environmentId: `env-${distro}`, distro } as WslHostDeploymentRecord,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the call uses only these methods.
    connector: connector as unknown as WslHostConnector,
    deps,
    removing: new Set(),
    parked: new Set(),
    isVisible: () => true,
    readyGeneration: () => options.ready ?? 1,
    retireConnectionChange: vi.fn(),
    publishStopped: vi.fn(),
    publishReady: vi.fn(),
    retry: vi.fn(async () => {}),
    wake: true
  }
  return { connector, port }
}

it('re-reads a list cached since a stop, so a call reaches a distro started outside Orca', async () => {
  noteWslDistroMayHaveStopped('Ubuntu')
  const { connector, port } = hostPort('Ubuntu')
  await connector.reachability('Ubuntu')
  running = ['Ubuntu']
  await ensureWslHostForRuntimeCall('env-Ubuntu', port)
  expect(connector.connect).toHaveBeenCalledWith('Ubuntu', { noBoot: true })
  expect(runningReads).toBe(2)
})

it('takes no extra read when the call already read the list fresh', async () => {
  const { connector, port } = hostPort('Debian')
  await expect(ensureWslHostForRuntimeCall('env-Debian', port)).rejects.toThrow()
  expect(connector.connect).not.toHaveBeenCalled()
  expect(runningReads).toBe(1)
})

it('reads on focus only while a stop awaits a start, never for a switched-off parked host', async () => {
  let clock = 0
  const recheck = createWslStoppedDistroRecheck(() => clock)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wiring calls only start().
  const service = { start: async () => {} } as unknown as WslHostService
  // Far past any list the cache holds, so only the focus path's own minute floor applies.
  const focus = createWslFocusRecheck(recheck, { now: () => 1e12 + clock })
  startWslHostServiceThenLaunchConnect(service, recheck, focus)
  const { port, connector } = hostPort('Alpine', { enabled: false, ready: 0 })
  await expect(ensureWslHostForRuntimeCall('env-Alpine', port)).rejects.toThrow()
  expect(port.parked.has('env-Alpine')).toBe(true)
  expect(connector.connect).not.toHaveBeenCalled()
  const before = runningReads
  for (let focus = 0; focus < 4; focus += 1) {
    clock += WSL_STOPPED_DISTRO_RECHECK_MS
    app.focus()
    await Promise.resolve()
  }
  expect(runningReads).toBe(before)
  const verify = vi.fn()
  deferUntilWslDistroRunning('Alpine', 'wsl-orcad-liveness:alpine', verify)
  running = ['Alpine']
  clock += WSL_STOPPED_DISTRO_RECHECK_MS
  app.focus()
  await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(1))
  expect(runningReads).toBe(before + 1)
  // A renderer's refused read lists on focus too; once it drains, focus lists nothing again.
  const reread = vi.fn()
  deferUntilWslDistroRunning('Mint', 'renderer-reask:fs-read', reread)
  running = ['Mint']
  for (let focus = 0; focus < 2; focus += 1) {
    clock += WSL_STOPPED_DISTRO_RECHECK_MS
    app.focus()
    await vi.waitFor(() => expect(reread).toHaveBeenCalledTimes(1))
  }
  expect(runningReads).toBe(before + 2)
})

/** Hosts the launch could not connect: each waits on its distro's first confirmed running list. */
async function launchDeferredHosts(
  distros: string[],
  launchRead: 'confirmed' | 'unavailable' = 'confirmed'
) {
  let clock = 0
  const recheck = createWslStoppedDistroRecheck(() => clock)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wiring calls only start().
  const service = { start: async () => {} } as unknown as WslHostService
  startWslHostServiceThenLaunchConnect(service, recheck)
  const { port, connector } = hostPort(distros[0])
  if (launchRead === 'unavailable') {
    port.deps.readRunningDistros = async () => ({ status: 'unavailable' })
  }
  const records = distros.map(
    (distro) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these fields.
      ({ environmentId: `env-${distro}`, distro }) as WslHostDeploymentRecord
  )
  const statuses = new Map<string, WslHostStatus>()
  const listeners = new Set<() => void>()
  const removed = new Set<string>()
  await connectWslHostsAtLaunch({
    deps: port.deps,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch uses only these methods.
    connector: connector as unknown as WslHostConnector,
    records: async () => records.filter((record) => !removed.has(record.environmentId)),
    mayWake: () => true,
    status: (id) => statuses.get(id),
    publish: (published, status) => {
      statuses.set(published.environmentId, {
        environmentId: published.environmentId,
        distro: published.distro,
        state: status.state,
        detail: null
      })
      listeners.forEach((listener) => listener())
    },
    onStatusesChanged: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
  // An unreadable launch read proves no stop, so it publishes nothing.
  for (const { environmentId } of records) {
    expect(statuses.get(environmentId)?.state).toBe(
      launchRead === 'confirmed' ? 'distro-stopped' : undefined
    )
  }
  const focus = (): void => {
    clock += WSL_STOPPED_DISTRO_RECHECK_MS
    app.focus()
  }
  const remove = (distro: string): void => {
    removed.add(`env-${distro}`)
    statuses.delete(`env-${distro}`)
    listeners.forEach((listener) => listener())
  }
  return { connector, focus, remove }
}

it('connects a launch-deferred host on focus once its distro was started outside Orca', async () => {
  const { connector, focus } = await launchDeferredHosts(['Fedora'])
  expect(connector.connect).not.toHaveBeenCalled()
  const before = runningReads
  running = ['Fedora']
  focus()
  await vi.waitFor(() =>
    expect(connector.connect).toHaveBeenCalledWith('Fedora', {
      noBoot: true,
      requireInstalled: true
    })
  )
  expect(runningReads).toBe(before + 1)
})

it('stops focus reads once a launch-deferred host is removed', async () => {
  const { connector, focus, remove } = await launchDeferredHosts(['Kali'])
  remove('Kali')
  await vi.waitFor(() => expect(awaitsWslDistroStart()).toBe(false))
  const before = runningReads
  for (let times = 0; times < 3; times += 1) {
    focus()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  expect(runningReads).toBe(before)
  expect(connector.connect).not.toHaveBeenCalled()
})

it('keeps one unpublished launch wait while another host connects', async () => {
  const { connector, focus } = await launchDeferredHosts(['Mint', 'Arch'], 'unavailable')
  running = ['Mint']
  focus()
  // Mint publishes Connecting, then Ready; Arch has no status yet and keeps its record.
  await vi.waitFor(() =>
    expect(connector.connect).toHaveBeenCalledWith('Mint', { noBoot: true, requireInstalled: true })
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  running = ['Mint', 'Arch']
  focus()
  await vi.waitFor(() =>
    expect(connector.connect).toHaveBeenCalledWith('Arch', { noBoot: true, requireInstalled: true })
  )
})

it('reads at most once for a switched-off, never-Ready host across switches and focuses', async () => {
  let clock = 0
  const recheck = createWslStoppedDistroRecheck(() => clock)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wiring calls only start().
  const service = { start: async () => {} } as unknown as WslHostService
  startWslHostServiceThenLaunchConnect(service, recheck)
  for (const distroRuns of [false, true]) {
    const distro = distroRuns ? 'Gentoo' : 'Void'
    running = distroRuns ? [distro] : []
    const { port, connector } = hostPort(distro, { enabled: false, ready: 0 })
    port.deps.recheckStoppedDistros = recheck
    const before = runningReads
    for (let call = 0; call < 8; call += 1) {
      clock += WSL_STOPPED_DISTRO_RECHECK_MS
      await expect(ensureWslHostForRuntimeCall(`env-${distro}`, port)).rejects.toThrow()
      app.focus()
    }
    expect(runningReads - before).toBeLessThanOrEqual(1)
    expect(connector.connect).not.toHaveBeenCalled()
  }
})
