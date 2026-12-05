// @orca-isolated-worker -- vi.mock replaces the environment store the launch module imports.
// #49559: launch connects opted-in WSL hosts whose distro already runs, and never boots one.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslOrcadConnectionStatus } from '../orcad/wsl-orcad-connection-status'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'
import type { WslRunningDistrosRead } from '../discovery/wsl-background-distro-gate'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { connectWslHostsAtLaunch, type WslHostLaunchPort } from './wsl-host-launch-connect'
import { noteWslHostIdleStop, withWslHostIdleStop } from './wsl-host-idle-stop'

const resolveEnvironment = vi.hoisted(() => vi.fn())
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment
}))

const UBUNTU = 'Ubuntu'
const ID = 'wsl:ubuntu'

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
  published: WslOrcadConnectionStatus[]
  statuses: Map<string, WslHostStatus>
}

function harness(
  records: WslHostDeploymentRecord[],
  read: WslRunningDistrosRead,
  options: {
    connect?: () => Promise<unknown>
    mayWake?: (record: WslHostDeploymentRecord) => boolean
    readDistroId?: (distro: string) => Promise<string | null>
    enabled?: boolean
  } = {}
): Harness {
  const connects: Harness['connects'] = []
  const probes = { count: 0 }
  const deferred = new Map<string, () => unknown>()
  const published: WslOrcadConnectionStatus[] = []
  const statuses = new Map<string, WslHostStatus>()
  const deps = {
    userDataPath: () => '/profile',
    isEnabled: () => options.enabled ?? true,
    readRunningDistros: async () => {
      probes.count += 1
      return read
    },
    deferUntilRunning: (_distro: string, key: string, task: () => unknown) => {
      deferred.set(key, task)
    },
    ...(options.readDistroId ? { readDistroId: options.readDistroId } : {})
  }
  const connector = {
    get: () => null,
    isSettling: () => false,
    connect: async (distro: string, connectOptions: unknown) => {
      connects.push({ distro, options: connectOptions })
      return options.connect ? options.connect() : {}
    }
  }
  const port: WslHostLaunchPort = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deps the launch connect reads
    deps: deps as unknown as WslHostServiceDependencies,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only get, isSettling and connect are read
    connector: connector as unknown as WslHostConnector,
    records: async () => records,
    mayWake: options.mayWake ?? ((entry: WslHostDeploymentRecord) => !entry.pendingStop),
    status: (environmentId: string) => statuses.get(environmentId),
    publish: (entry: WslHostDeploymentRecord, status: WslOrcadConnectionStatus) => {
      published.push(status)
      statuses.set(entry.environmentId, {
        environmentId: entry.environmentId,
        distro: entry.distro,
        state: status.state,
        detail: null
      })
    }
  }
  return { port, connects, probes, deferred, published, statuses }
}

const RUNNING: WslRunningDistrosRead = { status: 'confirmed', distros: [UBUNTU] }
const STOPPED: WslRunningDistrosRead = { status: 'confirmed', distros: [] }

beforeEach(() => {
  resolveEnvironment.mockReset()
  resolveEnvironment.mockResolvedValue({
    id: ID,
    orcadDeployment: { kind: 'wsl', distro: UBUNTU, localPort: 6801, remotePort: 6800 }
  })
})

describe('connecting WSL hosts at launch', () => {
  it('connects a running opted-in host once, without booting, behind a spinner', async () => {
    const h = harness([record()], RUNNING)
    await connectWslHostsAtLaunch(h.port)
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toEqual([{ distro: UBUNTU, options: { noBoot: true } }])
    expect(h.probes.count).toBe(1)
    expect(h.published[0]).toEqual({ state: 'connecting' })
    expect(h.deferred.size).toBe(0)
  })

  it('never connects or boots a stopped distro; it waits for the next running read', async () => {
    const h = harness([record()], STOPPED)
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
    expect(h.published).toEqual([
      { state: 'distro-stopped', terminals: 'exited', recovering: false }
    ])
    expect([...h.deferred.keys()]).toEqual([`wsl-host-launch:${ID}`])
  })

  it('treats a failed running-list read as not running: no connect, nothing published', async () => {
    const h = harness([record()], { status: 'unavailable' })
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
    expect(h.published).toHaveLength(0)
    expect(h.deferred.has(`wsl-host-launch:${ID}`)).toBe(true)
  })

  it('connects once on the deferred stopped-to-running edge, then not again', async () => {
    const h = harness([record()], STOPPED)
    await connectWslHostsAtLaunch(h.port)
    await h.deferred.get(`wsl-host-launch:${ID}`)?.()
    expect(h.connects).toEqual([{ distro: UBUNTU, options: { noBoot: true } }])
    // The host now reads Connecting (or Ready): a repeat of the edge finds it handled.
    await h.deferred.get(`wsl-host-launch:${ID}`)?.()
    expect(h.connects).toHaveLength(1)
  })

  it.each([
    ['opted out', record({ connectOnLaunch: false })],
    [
      'pending Remove',
      record({ pendingStop: { since: 1, reason: 'live', verdict: 'live' as const } })
    ]
  ])('skips a host with a %s and reads nothing when no host is left', async (_name, entry) => {
    const h = harness([entry], RUNNING)
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
    expect(h.probes.count).toBe(0)
  })

  it('skips a host whose Remove is in flight or whose hosts are turned off', async () => {
    const removing = harness([record()], RUNNING, { mayWake: () => false })
    await connectWslHostsAtLaunch(removing.port)
    const off = harness([record()], RUNNING, { enabled: false })
    await connectWslHostsAtLaunch(off.port)
    expect([...removing.connects, ...off.connects]).toHaveLength(0)
    expect(removing.probes.count + off.probes.count).toBe(0)
  })

  it('skips a host whose update waits on the user', async () => {
    const h = harness([record()], RUNNING)
    h.statuses.set(ID, {
      environmentId: ID,
      distro: UBUNTU,
      state: 'failed',
      detail: null,
      deferredUpdate: { candidateVersion: '2', code: 'x', reason: 'y', forceable: true }
    })
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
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

  it('never re-dials a host Orca stopped idle while its distro stays up', async () => {
    const id = 'wsl:idle'
    noteWslHostIdleStop(id)
    const h = harness([record({ environmentId: id })], RUNNING)
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hold reads only environmentId
    const connection = { environmentId: id } as WslOrcadConnection
    withWslHostIdleStop(UBUNTU, connection, { state: 'ready', census: null })
  })

  it('takes back the spinner after a quiet no-boot refusal and does not retry', async () => {
    const h = harness([record()], RUNNING, {
      connect: () => Promise.reject(new Error('not running'))
    })
    await connectWslHostsAtLaunch(h.port)
    expect(h.published).toEqual([{ state: 'connecting' }, { state: 'closed' }])
    expect(h.connects).toHaveLength(1)
    expect(h.deferred.size).toBe(0)
  })
})
