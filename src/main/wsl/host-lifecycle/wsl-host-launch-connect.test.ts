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
import { noteWslHostIdleStop, withWslHostIdleStop } from './wsl-host-idle-stop'
import {
  WslDistroNotRunningError,
  WslOrcadConnectionSupersededError,
  WslOrcadLaunchDeferredError,
  WslOrcadNotInstalledError
} from '../orcad/wsl-orcad-connection-errors'
import { OrcadHostUnsupportedError } from '../../orcad/diagnostics/orcad-host-unavailable'
import { OrcadLaunchBlockedError } from '../../managed-server/activation/orcad-launch-blocked'
import { OrcadManagedIdentityError } from '../../managed-server/lifecycle/orcad-managed-tunnel-identity'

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
  setState: (
    environmentId: string,
    state: WslHostStatus['state'],
    deferredUpdate?: WslHostStatus['deferredUpdate']
  ) => void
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
  const setState = (
    environmentId: string,
    state: WslHostStatus['state'],
    deferredUpdate?: WslHostStatus['deferredUpdate']
  ): void => {
    const distro = records.find((entry) => entry.environmentId === environmentId)?.distro ?? ''
    statuses.set(environmentId, {
      environmentId,
      distro,
      state,
      detail: null,
      ...(deferredUpdate ? { deferredUpdate } : {})
    })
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

afterEach(() => {
  vi.useRealTimers()
})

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

  it('retries a transient launch error after backoff while the distro stays running', async () => {
    vi.useFakeTimers()
    let calls = 0
    const h = harness([record()], RUNNING, {
      connect: async (_distro, self) => {
        calls += 1
        if (calls === 1) {
          self.setState(ID, 'failed')
          throw new Error('EADDRINUSE')
        }
      }
    })
    await connectWslHostsAtLaunch(h.port)
    expect(calls).toBe(1)
    expect(h.statuses.get(ID)?.state).toBe('failed')

    await vi.advanceTimersByTimeAsync(2_000)
    expect(calls).toBe(2)
    expect(h.statuses.get(ID)?.state).toBe('ready')
  })

  it('retries a quiet transient launch error after resetting the spinner to closed', async () => {
    vi.useFakeTimers()
    let calls = 0
    const h = harness([record()], RUNNING, {
      connect: async () => {
        calls += 1
        if (calls === 1) {
          throw new Error('transient quiet failure')
        }
      }
    })
    await connectWslHostsAtLaunch(h.port)
    expect(calls).toBe(1)
    expect(h.statuses.get(ID)?.state).toBe('closed')

    await vi.advanceTimersByTimeAsync(2_000)
    expect(calls).toBe(2)
    expect(h.statuses.get(ID)?.state).toBe('ready')
  })

  it('retries when distro registry identity is temporarily unreadable, but skips a mismatch', async () => {
    vi.useFakeTimers()
    const distroId = '00000000-0000-0000-0000-000000000001'
    let reads = 0
    const h = harness([record({ distroId })], RUNNING, {
      readDistroId: async () => (++reads === 1 ? null : distroId)
    })
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(h.connects).toEqual([{ distro: UBUNTU, options: NO_BOOT }])
    expect(h.statuses.get(ID)?.state).toBe('ready')
  })

  it('stops retrying and defers if the distro stops before the retry timer fires', async () => {
    vi.useFakeTimers()
    let readResult: WslRunningDistrosRead = RUNNING
    const h = harness([record()], RUNNING, {
      connect: async () => {
        readResult = STOPPED
        throw new Error('transient restart error')
      }
    })
    h.port.deps.readRunningDistros = async () => readResult
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(h.connects).toHaveLength(1)
    expect(h.statuses.get(ID)?.state).toBe('distro-stopped')
    expect(h.deferred.has(KEY)).toBe(true)
  })

  it('does not retry permanent launch errors or after ready arrives from another path', async () => {
    vi.useFakeTimers()
    const deferredLaunch = new WslOrcadLaunchDeferredError({
      outcome: 'deferred',
      distro: 'Ubuntu',
      reason: 'live terminals',
      code: 'deferred',
      candidateVersion: '2',
      forceable: true
    })
    const permanentBlockedDeferred = new WslOrcadLaunchDeferredError({
      outcome: 'deferred',
      distro: 'Ubuntu',
      reason: 'blocked',
      code: 'S2:blocked',
      candidateVersion: '2',
      forceable: false,
      launchBlocked: new OrcadLaunchBlockedError('S2:blocked', false)
    })
    const retryableDeferredLaunch = new WslOrcadLaunchDeferredError({
      outcome: 'deferred',
      distro: 'Ubuntu',
      reason: 'launch lock',
      code: 'M2:lock',
      candidateVersion: '2',
      forceable: false,
      launchBlocked: new OrcadLaunchBlockedError('M2:lock', true)
    })
    const blocked = new OrcadLaunchBlockedError('S2:blocked', false)
    const unsupported = new OrcadHostUnsupportedError('unsupported')
    const superseded = new WslOrcadConnectionSupersededError('superseded')
    const sealedForeign = OrcadManagedIdentityError.foreignPort(6800, 'sealed', true)
    const keyChanged = OrcadManagedIdentityError.wslHostKeyChanged('Ubuntu', 'changed')
    const replaced = OrcadManagedIdentityError.replacedServer(
      { id: ID, name: 'Ubuntu' },
      'replaced'
    )
    for (const err of [
      deferredLaunch,
      permanentBlockedDeferred,
      blocked,
      unsupported,
      superseded,
      sealedForeign,
      keyChanged,
      replaced
    ]) {
      const h = harness([record()], RUNNING, {
        connect: async () => {
          throw err
        }
      })
      await connectWslHostsAtLaunch(h.port)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(h.connects).toHaveLength(1)
    }

    for (const retryableErr of [
      new OrcadLaunchBlockedError('M2:lock', true),
      retryableDeferredLaunch,
      OrcadManagedIdentityError.foreignPort(6800, 'restart', false)
    ]) {
      let tries = 0
      const h = harness([record()], RUNNING, {
        connect: async (_distro, self) => {
          tries += 1
          if (tries === 1) {
            if (retryableErr instanceof WslOrcadLaunchDeferredError) {
              self.setState(ID, 'failed', {
                candidateVersion: '2',
                code: 'M2:lock',
                reason: 'launch lock',
                forceable: false
              })
            }
            throw retryableErr
          }
        }
      })
      await connectWslHostsAtLaunch(h.port)
      expect(h.connects).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(h.connects).toHaveLength(2)
    }

    let delayedDeferredTries = 0
    const delayedDeferred = harness([record()], RUNNING, {
      connect: async () => {
        delayedDeferredTries += 1
        if (delayedDeferredTries === 1) {
          throw retryableDeferredLaunch
        }
      }
    })
    await connectWslHostsAtLaunch(delayedDeferred.port)
    delayedDeferred.setState(ID, 'failed', {
      candidateVersion: '2',
      code: 'M2:lock',
      reason: 'launch lock',
      forceable: false
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(delayedDeferred.connects).toHaveLength(2)

    const concurrentDeferral = harness([record()], RUNNING, {
      connect: async (_distro, self) => {
        self.setState(ID, 'failed', {
          candidateVersion: '2',
          code: 'deferred',
          reason: 'live terminals',
          forceable: true
        })
        throw new Error('EADDRINUSE')
      }
    })
    await connectWslHostsAtLaunch(concurrentDeferral.port)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(concurrentDeferral.connects).toHaveLength(1)

    const cancelled = harness([record()], RUNNING, {
      connect: async () => {
        throw new Error('transient error')
      }
    })
    await connectWslHostsAtLaunch(cancelled.port)
    cancelled.setState(ID, 'ready')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cancelled.connects).toHaveLength(1)
  })

  it('keeps retrying when running-list reads return unavailable and skips replaced failed statuses', async () => {
    vi.useFakeTimers()
    const unavailable: WslRunningDistrosRead = { status: 'unavailable' }
    let reads = 0
    const h = harness([record()], RUNNING, {
      connect: async () => {
        if (reads <= 1) {
          throw new Error('transient error')
        }
      }
    })
    h.port.deps.readRunningDistros = async () => {
      reads += 1
      return reads === 2 ? unavailable : RUNNING
    }
    await connectWslHostsAtLaunch(h.port)
    expect(h.connects).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(h.connects).toHaveLength(1)
    expect(h.deferred.has(KEY)).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.connects).toHaveLength(2)

    const replaced = harness([record()], RUNNING, {
      connect: async (_distro, state) => {
        state.setState(ID, 'failed')
        throw new Error('transient error')
      }
    })
    await connectWslHostsAtLaunch(replaced.port)
    replaced.setState(ID, 'failed')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(replaced.connects).toHaveLength(1)
  })

  it('keeps retry alive across delayed Failed after Closed and honors post-await opt-out', async () => {
    vi.useFakeTimers()
    let attempts = 0
    const delayed = harness([record()], RUNNING, {
      connect: async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('transient')
        }
      }
    })
    await connectWslHostsAtLaunch(delayed.port)
    delayed.setState(ID, 'failed')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(delayed.connects).toHaveLength(2)

    let current = record()
    const optedOut = harness([current], RUNNING, {
      readDistroId: async () => {
        current = record({ connectOnLaunch: false })
        return 'guid-1'
      }
    })
    current = record({ distroId: 'guid-1' })
    optedOut.port.records = async () => [current]
    await connectWslHostsAtLaunch(optedOut.port)
    expect(optedOut.connects).toHaveLength(0)

    let failReads = 0
    const exhausted = harness([record()], RUNNING, {
      connect: async (_distro, state) => {
        if (failReads <= 1) {
          state.setState(ID, 'failed')
          throw new Error('transient')
        }
      }
    })
    exhausted.port.deps.readRunningDistros = async () => {
      failReads += 1
      return failReads === 1 ? RUNNING : { status: 'unavailable' }
    }
    await connectWslHostsAtLaunch(exhausted.port)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(exhausted.deferred.has(KEY)).toBe(true)
    failReads = 10
    await exhausted.deferred.get(KEY)?.()
    expect(exhausted.connects).toHaveLength(2)

    const distroId = '00000000-0000-0000-0000-000000000099'
    const unreadable = harness([record({ distroId })], RUNNING, {
      readDistroId: async () => null
    })
    await connectWslHostsAtLaunch(unreadable.port)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(unreadable.deferred.has(KEY)).toBe(true)
    expect(unreadable.connects).toHaveLength(0)
  })

  it('retries transient store and pairing read errors, while stopping on removal or unpaired host', async () => {
    vi.useFakeTimers()
    const baseRecord = record()
    let storeReads = 0
    const storeFlake = harness([baseRecord], RUNNING, {
      connect: async () => {
        if (storeReads <= 3) {
          throw new Error('transient connect')
        }
      }
    })
    storeFlake.port.records = async () => {
      storeReads += 1
      if (storeReads === 4) {
        throw new Error('EIO')
      }
      return [baseRecord]
    }
    await connectWslHostsAtLaunch(storeFlake.port)
    expect(storeFlake.connects).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(storeFlake.connects).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(storeFlake.connects).toHaveLength(2)

    let removedReads = 0
    const removed = harness([baseRecord], RUNNING, {
      connect: async () => {
        throw new Error('transient connect')
      }
    })
    removed.port.records = async () => (++removedReads >= 4 ? [] : [baseRecord])
    await connectWslHostsAtLaunch(removed.port)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(removed.connects).toHaveLength(1)
    expect(removed.deferred.has(KEY)).toBe(false)

    let envCalls = 0
    resolveEnvironment.mockImplementation(async (_path: string, id: string) => {
      envCalls += 1
      if (envCalls === 1) {
        throw new Error('transient env read')
      }
      return {
        id,
        orcadDeployment: { kind: 'wsl', distro: UBUNTU, localPort: 6801, remotePort: 6800 }
      }
    })
    const envFlake = harness([baseRecord], RUNNING)
    await connectWslHostsAtLaunch(envFlake.port)
    expect(envFlake.connects).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(envFlake.connects).toHaveLength(1)

    resolveEnvironment.mockResolvedValue({ id: ID, orcadDeployment: null })
    const unpaired = harness([baseRecord], RUNNING)
    await connectWslHostsAtLaunch(unpaired.port)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(unpaired.connects).toHaveLength(0)
    expect(unpaired.deferred.has(KEY)).toBe(false)
  })
})
