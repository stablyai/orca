// @orca-isolated-worker -- vi.mock replaces the environment store the launch module imports.
// #49559: launch connects opted-in WSL hosts whose distro already runs, and never boots one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslOrcadConnectionStatus } from '../orcad/wsl-orcad-connection-status'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'
import type { WslRunningDistrosRead } from '../discovery/wsl-background-distro-gate'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { connectWslHostsAtLaunch, type WslHostLaunchPort } from './wsl-host-launch-connect'
import { OrcadHostUnsupportedError } from '../../orcad/diagnostics/orcad-host-unavailable'
import { noteWslHostIdleStop, withWslHostIdleStop } from './wsl-host-idle-stop'
import {
  WslDistroNotRunningError,
  WslDistroUnverifiableConnectError,
  WslOrcadNotInstalledError
} from '../orcad/wsl-orcad-connection-errors'

const resolveEnvironment = vi.hoisted(() => vi.fn())
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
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

const NO_BOOT = { noBoot: true, requireInstalled: true }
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
  it('connects a running opted-in host once, without booting or installing, behind a spinner', async () => {
    const h = harness([record()], RUNNING)
    await connectWslHostsAtLaunch(h.port)
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toEqual([{ distro: UBUNTU, options: NO_BOOT }])
    expect(h.probes.count).toBe(1)
    expect(h.published).toEqual([{ state: 'connecting' }, { state: 'ready', census: null }])
    expect(h.deferred.size).toBe(0)
  })

  it('never connects or boots a stopped distro; it waits for the next running read', async () => {
    const h = harness([record()], STOPPED)
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
    expect(h.published).toEqual([
      { state: 'distro-stopped', terminals: 'exited', recovering: false }
    ])
    expect([...h.deferred.keys()]).toEqual([KEY])
  })

  it('treats a failed running-list read as not running: no connect, nothing published', async () => {
    const h = harness([record()], { status: 'unavailable' })
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
    expect(h.published).toHaveLength(0)
    expect(h.deferred.has(KEY)).toBe(true)
  })

  it('connects once on the deferred stopped-to-running edge, then not again', async () => {
    const h = harness([record()], STOPPED)
    await connectWslHostsAtLaunch(h.port)
    const edge = h.deferred.get(KEY)
    await edge?.()
    expect(h.connects).toEqual([{ distro: UBUNTU, options: NO_BOOT }])
    // Ready now: a repeat of the edge finds it handled.
    await edge?.()
    expect(h.connects).toHaveLength(1)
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

  it('does not spin over a host a focus connected during its pre-connect checks', async () => {
    const h = harness([record()], RUNNING)
    resolveEnvironment.mockImplementation(async (_path: string, id: string) => {
      h.setState(ID, 'ready')
      return { id, orcadDeployment: { kind: 'wsl', distro: UBUNTU, localPort: 1, remotePort: 2 } }
    })
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)
    expect(h.statuses.get(ID)?.state).toBe('ready')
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

  it('skips a host whose update this run waits on the user', async () => {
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
    withWslHostIdleStop(UBUNTU, { ...BRIDGE, environmentId: id }, { state: 'ready', census: null })
  })

  it('on a no-boot refusal takes back the spinner and waits for the next running edge', async () => {
    const h = harness([record()], RUNNING, {
      connect: () => Promise.reject(new WslDistroNotRunningError(UBUNTU))
    })
    await connectWslHostsAtLaunch(h.port)
    expect(h.published).toEqual([{ state: 'connecting' }, { state: 'closed' }])
    expect(h.connects).toHaveLength(1)
    expect([...h.deferred.keys()]).toEqual([KEY])
  })

  it('leaves a host with no server installed for the user to connect, with no retry', async () => {
    const h = harness([record()], RUNNING, {
      connect: () => Promise.reject(new WslOrcadNotInstalledError(UBUNTU))
    })
    await connectWslHostsAtLaunch(h.port)
    expect(h.published).toEqual([{ state: 'connecting' }, { state: 'closed' }])
    expect(h.deferred.size).toBe(0)
  })

  describe('after a connect that failed while the distro runs', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    /** Fails the first `failures` connects the way the connector does: Failed, then a rejection. */
    function flaky(failures: number, error: Error): Harness {
      let left = failures
      return harness([record()], RUNNING, {
        connect: async (_distro, h) => {
          if (left > 0) {
            left -= 1
            h.setState(ID, 'failed')
            throw error
          }
        }
      })
    }

    it('keeps trying without booting or installing until it connects, then stops', async () => {
      const h = flaky(6, new Error('bridge closed'))
      await connectWslHostsAtLaunch(h.port)
      expect(h.statuses.get(ID)?.state).toBe('failed')
      await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
      expect(h.statuses.get(ID)?.state).toBe('ready')
      expect(h.connects.map((connect) => connect.options)).toEqual([
        NO_BOOT,
        ...Array.from({ length: 6 }, () => ({ ...NO_BOOT, background: true }))
      ])
      // The spinner shows for the first try only, so the failure reason stays readable.
      expect(h.published).toEqual([{ state: 'connecting' }, { state: 'ready', census: null }])
    })

    it('waits for the running edge once a retry finds the distro stopped', async () => {
      let calls = 0
      const h = harness([record()], RUNNING, {
        connect: async () => {
          calls += 1
          throw calls === 1 ? new Error('bridge closed') : new WslDistroNotRunningError(UBUNTU)
        }
      })
      await connectWslHostsAtLaunch(h.port)
      await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
      expect(h.connects).toHaveLength(2)
      expect([...h.deferred.keys()]).toEqual([KEY])
    })

    it('leaves a stop published between tries alone and waits for the running edge', async () => {
      const h = flaky(6, new Error('bridge closed'))
      await connectWslHostsAtLaunch(h.port)
      h.setState(ID, 'distro-stopped')
      await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
      expect(h.connects).toHaveLength(1)
      expect(h.statuses.get(ID)?.state).toBe('distro-stopped')
      expect([...h.deferred.keys()]).toEqual([KEY])
    })

    it('leaves the failure of a connect the user started meanwhile on screen', async () => {
      const h = flaky(6, new Error('bridge closed'))
      await connectWslHostsAtLaunch(h.port)
      h.setState(ID, 'connecting')
      h.setState(ID, 'failed')
      await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
      expect(h.connects).toHaveLength(1)
    })

    it('keeps the failure of a connect the user started while the distro was stopped', async () => {
      const h = harness([record()], STOPPED)
      await connectWslHostsAtLaunch(h.port)
      const edge = h.deferred.get(KEY)
      h.setState(ID, 'connecting')
      expect(h.cancelled).toEqual([KEY])
      h.setState(ID, 'failed')
      await edge?.()
      expect(h.connects).toHaveLength(0)
    })

    it('recovers after WSL did not answer whether the distro runs', async () => {
      let calls = 0
      const h = harness([record()], RUNNING, {
        connect: async (_distro, self) => {
          calls += 1
          if (calls === 1) {
            self.setState(ID, 'unverifiable')
            throw new WslDistroUnverifiableConnectError(UBUNTU)
          }
        }
      })
      await connectWslHostsAtLaunch(h.port)
      await h.deferred.get(KEY)?.()
      expect(h.connects).toHaveLength(1)
      h.setState(ID, 'failed')
      await vi.advanceTimersByTimeAsync(15_000)
      expect(h.connects).toHaveLength(2)
      expect(h.statuses.get(ID)?.state).toBe('ready')
    })

    it.each([
      ['orcad_update_terminals_running', 2],
      ['orcad_activation_policy_refused', 1]
    ])(
      'after a connect that failed with the deferral %s, connects %i time(s)',
      async (code, connects) => {
        let calls = 0
        const h = harness([record()], RUNNING, {
          connect: async (_distro, self) => {
            calls += 1
            if (calls === 1) {
              self.statuses.set(ID, {
                environmentId: ID,
                distro: UBUNTU,
                state: 'failed',
                detail: null,
                deferredUpdate: { candidateVersion: '2', code, reason: 'y', forceable: true }
              })
              throw new Error('deferred')
            }
          }
        })
        await connectWslHostsAtLaunch(h.port)
        await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
        expect(h.connects).toHaveLength(connects)
      }
    )

    it('stops at the first retry only the user can clear', async () => {
      let calls = 0
      const h = harness([record()], RUNNING, {
        connect: async () => {
          calls += 1
          throw calls === 1
            ? new Error('bridge closed')
            : new OrcadHostUnsupportedError('glibc too old')
        }
      })
      await connectWslHostsAtLaunch(h.port)
      await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
      expect(h.connects).toHaveLength(2)
    })
  })
})
