// @orca-isolated-worker -- vi.mock replaces the environment store the launch module imports.
// #49559: launch connects opted-in WSL hosts whose distro already runs, and never boots one.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostStatus } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslOrcadConnectionStatus } from '../../orcad/connection/wsl-orcad-connection-status'
import type { WslOrcadConnection } from '../../orcad/connection/wsl-orcad-connection-types'
import type { WslRunningDistrosRead } from '../../discovery/wsl-background-distro-gate'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { connectWslHostsAtLaunch, type WslHostLaunchPort } from './wsl-host-launch-connect'
import { noteWslHostIdleStop, withWslHostIdleStop } from '../wsl-host-idle-stop'

const resolveEnvironment = vi.hoisted(() => vi.fn())
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment
}))

const UBUNTU = 'Ubuntu'
const ID = 'wsl:ubuntu'
const DEBIAN = 'Debian'
const DEBIAN_ID = 'wsl:debian'

function record(overrides: Partial<WslHostDeploymentRecord> = {}): WslHostDeploymentRecord {
  return {
    kind: 'wsl',
    distro: UBUNTU,
    localPort: 6801,
    remotePort: 6800,
    environmentId: ID,
    createdAt: 1,
    ...overrides
  }
}

type Harness = {
  port: WslHostLaunchPort
  connects: { distro: string; options: unknown }[]
  probes: { count: number }
  deferred: Map<string, () => unknown>
  cancelled: string[]
  published: WslOrcadConnectionStatus[]
  statuses: Map<string, WslHostStatus>
  /** Another path (a focus, the user's Connect, liveness) publishing this host's status. */
  setState: (environmentId: string, state: WslHostStatus['state']) => void
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch only checks it exists
const BRIDGE = {} as WslOrcadConnection

function harness(
  records: WslHostDeploymentRecord[],
  read: WslRunningDistrosRead,
  options: {
    connect?: (distro: string, h: Harness) => Promise<unknown>
    mayWake?: (record: WslHostDeploymentRecord) => boolean
    readDistroId?: (distro: string) => Promise<string | null>
    enabled?: boolean
  } = {}
): Harness {
  const connects: Harness['connects'] = []
  const probes = { count: 0 }
  const deferred = new Map<string, () => unknown>()
  const cancelled: string[] = []
  const published: WslOrcadConnectionStatus[] = []
  const statuses = new Map<string, WslHostStatus>()
  const bridges = new Set<string>()
  const listeners = new Set<() => void>()
  const setState = (environmentId: string, state: WslHostStatus['state']): void => {
    const distro = records.find((entry) => entry.environmentId === environmentId)?.distro ?? ''
    statuses.set(environmentId, { environmentId, distro, state, detail: null })
    listeners.forEach((listener) => listener())
  }
  const deps = {
    userDataPath: () => '/profile',
    isEnabled: () => options.enabled ?? true,
    readRunningDistros: async () => {
      probes.count += 1
      return read
    },
    deferUntilRunning: (_distro: string, key: string, task: () => unknown) => {
      deferred.set(key, task)
      return () => {
        cancelled.push(key)
        deferred.delete(key)
      }
    },
    ...(options.readDistroId ? { readDistroId: options.readDistroId } : {})
  }
  const connector = {
    get: (distro: string) => (bridges.has(distro) ? BRIDGE : null),
    isSettling: () => false,
    connect: async (distro: string, connectOptions: unknown) => {
      connects.push({ distro, options: connectOptions })
      await options.connect?.(distro, h)
      bridges.add(distro)
      return BRIDGE
    }
  }
  const port: WslHostLaunchPort = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deps the launch connect reads
    deps: deps as unknown as WslHostServiceDependencies,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only get, isSettling and connect are read
    connector: connector as unknown as WslHostConnector,
    records: async () => records,
    connectFailed: () => {},
    mayWake: options.mayWake ?? ((entry: WslHostDeploymentRecord) => !entry.pendingStop),
    status: (environmentId: string) => statuses.get(environmentId),
    publish: (entry: WslHostDeploymentRecord, status: WslOrcadConnectionStatus) => {
      published.push(status)
      setState(entry.environmentId, status.state)
    },
    onStatusesChanged: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  const h: Harness = { port, connects, probes, deferred, cancelled, published, statuses, setState }
  return h
}
const KEY = `wsl-host-launch:${ID}`

const RUNNING: WslRunningDistrosRead = { status: 'confirmed', distros: [UBUNTU] }
const STOPPED: WslRunningDistrosRead = { status: 'confirmed', distros: [] }

beforeEach(() => {
  resolveEnvironment.mockReset()
  resolveEnvironment.mockImplementation(async (_path: string, id: string) => ({
    id,
    orcadDeployment: {
      kind: 'wsl',
      distro: id === DEBIAN_ID ? DEBIAN : UBUNTU,
      localPort: 6801,
      remotePort: 6800
    }
  }))
})

describe('connecting WSL hosts at launch', () => {
  it('never connects or boots a stopped distro; it waits for the next running read', async () => {
    const h = harness([record()], STOPPED)
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
    expect(h.published).toEqual([
      { state: 'distro-stopped', terminals: 'exited', recovering: false }
    ])
    expect([...h.deferred.keys()]).toEqual([KEY])
  })

  it('drops a deferral once the host reaches Ready some other way, so an idle stop is never re-dialed', async () => {
    const h = harness([record()], STOPPED)
    await connectWslHostsAtLaunch(h.port)
    const edge = h.deferred.get(KEY)
    h.setState(ID, 'ready')
    expect(h.cancelled).toEqual([KEY])
    // Later Orca stops it idle while the distro stays up; a stray edge still must not dial it.
    noteWslHostIdleStop(ID)
    h.setState(ID, 'idle')
    await edge?.()
    expect(h.connects).toHaveLength(0)
    withWslHostIdleStop(UBUNTU, { ...BRIDGE, environmentId: ID }, { state: 'ready', census: null })
  })

  it('does not publish Distro stopped over a host another path connected meanwhile', async () => {
    const debian = record({ distro: DEBIAN, environmentId: DEBIAN_ID })
    const h = harness([record(), debian], RUNNING, {
      // While Ubuntu connects, the user's focus connects Debian.
      connect: async (distro, self) => {
        if (distro === UBUNTU) {
          self.setState(DEBIAN_ID, 'ready')
        }
      }
    })
    await connectWslHostsAtLaunch(h.port)
    expect(h.statuses.get(DEBIAN_ID)?.state).toBe('ready')
    expect(h.published.some((status) => status.state === 'distro-stopped')).toBe(false)
    expect(h.deferred.size).toBe(0)
  })

  it('skips a host whose pairing no longer names it a WSL host (key mismatch)', async () => {
    resolveEnvironment.mockResolvedValue({ id: ID, orcadDeployment: null })
    const h = harness([record()], RUNNING)
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
  })

  it('skips a distro re-imported under the same name (identity reset)', async () => {
    const distroId = '00000000-0000-0000-0000-000000000001'
    const h = harness([record({ distroId })], RUNNING, {
      readDistroId: async () => '00000000-0000-0000-0000-000000000002'
    })
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
  })

  it('counts a failed connect only once its retry failed too', async () => {
    vi.useFakeTimers()
    const h = harness([record()], RUNNING, {
      connect: async (_distro, { setState }) => {
        setState(ID, 'failed')
        throw new Error('no answer')
      }
    })
    const counted = vi.fn()
    h.port.connectFailed = counted
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(1)
    expect(counted).not.toHaveBeenCalled()
    await vi.runOnlyPendingTimersAsync()
    expect(h.connects).toHaveLength(2)
    expect(counted).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('never re-dials a host Orca stopped idle while its distro stays up', async () => {
    const id = 'wsl:idle'
    noteWslHostIdleStop(id)
    const h = harness([record({ environmentId: id })], RUNNING)
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
    withWslHostIdleStop(UBUNTU, { ...BRIDGE, environmentId: id }, { state: 'ready', census: null })
  })
})
