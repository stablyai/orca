// E9: a no-boot (background) connect's stop fence used to end with its deploy, so the listener's
// dials (pairing check, recovery's census) and a pairing repair could boot a distro stopped later.
import { describe, expect, it, vi } from 'vitest'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import {
  PAIRING_OFFER_VERSION,
  type PairingOffer
} from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type * as WslHostStore from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { ServeReadiness } from '../../server/serve-readiness'
import { noteWslDistroMayHaveStopped } from '../discovery/wsl-background-distro-gate'
import type * as HostTransport from './wsl-orcad-host-transport'
import {
  assertNoHeldBackgroundStop,
  holdBackgroundStopFence,
  isBackgroundFenced,
  openWslConnectStopFence
} from './wsl-orcad-connect-stop-fence'
import { runAsWslUserAct } from '../discovery/wsl-user-act-scope'
import { WslDistroNotRunningError } from './wsl-orcad-connection-errors'
import { WslOrcadConnectionManager } from './wsl-orcad-connection'
import type { WslOrcadConnectionStatus } from './wsl-orcad-connection-status'
import type { WslOrcadLaunch } from './wsl-orcad-launch-contract'
import { recoverWslOrcad } from './wsl-orcad-liveness-recovery'
import { liveWslOrcadPairingRepairDeps } from './wsl-orcad-pairing-repair'
import { WslOrcadReconnectBackoff } from './wsl-orcad-reconnect-backoff'

const repairSpawns = vi.hoisted((): { guest: string[]; gates: number } => ({ guest: [], gates: 0 }))

// The repair's real WSL transport, with every wsl.exe it would start recorded instead.
vi.mock('./wsl-orcad-host-transport', async (importOriginal) => {
  const actual = await importOriginal<typeof HostTransport>()
  const spawn: PipedProcessSpawner = (spec) => {
    repairSpawns.guest.push((spec.args ?? []).join(' '))
    throw new Error('a wsl.exe started')
  }
  return {
    ...actual,
    createWslOrcadHostTransport: (options: HostTransport.WslOrcadHostTransportOptions) => {
      const transport = actual.createWslOrcadHostTransport({ ...options, spawn })
      const gateSpawns = transport.gateSpawns
      // Counted: a gated transport notes its loops' unasked exits as stops.
      transport.gateSpawns = (check) => {
        repairSpawns.gates += 1
        return gateSpawns(check)
      }
      return transport
    }
  }
})

vi.mock(
  '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store',
  async (importOriginal) => ({
    ...(await importOriginal<typeof WslHostStore>()),
    findWslHostDeployment: async () => ({
      distro: 'RepairDistro',
      localPort: 41000,
      remotePort: 6800
    })
  })
)

const paired: PairingOffer = {
  v: PAIRING_OFFER_VERSION,
  endpoint: 'ws://127.0.0.1:6800',
  deviceToken: 'token',
  publicKeyB64: 'RRRR'
}

const readiness: ServeReadiness = {
  runtimeId: 'runtime',
  boundEndpoint: null,
  advertisedEndpoint: null,
  managedWslCliReconciliation: 'settled',
  pairing: { available: false, reason: 'disabled_by_operator', guidance: 'enrolled clients only' }
}

function launchFor(distro: string): Extract<WslOrcadLaunch, { outcome: 'ready' }> {
  return {
    outcome: 'ready',
    distro,
    distroId: null,
    linuxUser: 'qauser',
    defaultLinuxUser: null,
    port: 6800,
    fullVersion: '1.0.0',
    pid: 42,
    readiness,
    holder: 'spawned'
  }
}

/**
 * A manager whose deploy succeeds, and whose listener records the transport its dials use. `dial`
 * runs one listener dial (one wsl.exe bridge in production) and reports whether it spawned.
 */
function harness(distro: string, onVerify: (dial: () => Promise<boolean>) => Promise<void>) {
  const spawned: string[] = []
  const transport: OrcadHostTransport = {
    // Records the wsl.exe a dial would start; no test reads the bridge it would carry.
    exec: async (command): Promise<RemoteCommandChannel> => {
      spawned.push(command)
      throw new Error('bridge stub')
    },
    writeFile: async () => {},
    uploadDirectory: async () => {},
    usesSystemSshTransport: () => false,
    getConnectGeneration: () => 0,
    getTarget: () => ({ kind: 'wsl', id: `wsl:${distro}`, distro, label: distro })
  }
  let listened: OrcadHostTransport | null = null
  const dial = async (): Promise<boolean> => {
    const before = spawned.length
    await listened?.exec('bridge').catch(() => {})
    return spawned.length > before
  }
  const published: WslOrcadConnectionStatus[] = []
  const manager = new WslOrcadConnectionManager({
    createTransport: () => transport,
    deployAndLaunch: async () => launchFor(distro),
    getPairingOffer: async () => paired,
    listen: async (listenTransport, options) => {
      listened = listenTransport
      return {
        entry: {
          id: `wsl-orcad:${options.environmentId}`,
          connectionId: options.environmentId,
          localPort: 41000,
          remoteHost: '127.0.0.1',
          remotePort: options.remotePort
        },
        close: async () => {},
        dispose: () => {}
      }
    },
    verifyIdentity: async () => {
      await onVerify(dial)
      return { verdict: 'verified' }
    },
    onChange: (_distro, _connection, status) => void published.push(status)
  })
  return { manager, spawned, dial, published }
}

const running = async (): Promise<boolean> => true

describe('a no-boot connect after its deploy', () => {
  it('refuses its pairing check dial and fails once a stop is heard', async () => {
    let spawnedAfterStop: boolean | null = null
    const { manager, published } = harness('PairDistro', async (dial) => {
      // `wsl --terminate` lands after the deploy, while the pairing check is about to dial.
      noteWslDistroMayHaveStopped('PairDistro')
      spawnedAfterStop = await dial()
    })
    await expect(manager.ensure('PairDistro', { requireRunning: running })).rejects.toBeInstanceOf(
      WslDistroNotRunningError
    )
    expect(spawnedAfterStop).toBe(false)
    expect(manager.get('PairDistro')).toBeNull()
    expect(published.some((status) => status.state === 'ready')).toBe(false)
  })

  it("still lets a user connect's own dials boot the distro", async () => {
    let spawnedAfterStop: boolean | null = null
    const { manager } = harness('UserDistro', async (dial) => {
      noteWslDistroMayHaveStopped('UserDistro')
      spawnedAfterStop = await dial()
    })
    await expect(manager.ensure('UserDistro')).resolves.toMatchObject({ distro: 'UserDistro' })
    expect(spawnedAfterStop).toBe(true)
  })

  it("lets a user connect dial while a background recovery's fence heard a stop", async () => {
    const fence = openWslConnectStopFence('SharedDistro')
    holdBackgroundStopFence('SharedDistro', fence)
    noteWslDistroMayHaveStopped('SharedDistro')
    let spawned: boolean | null = null
    const { manager, dial } = harness('SharedDistro', async (verifyDial) => {
      spawned = await verifyDial()
    })
    try {
      await expect(manager.ensure('SharedDistro')).resolves.toMatchObject({
        distro: 'SharedDistro'
      })
      expect(spawned).toBe(true)
      // Once the user connect ended, the background fence refuses dials again.
      expect(await dial()).toBe(false)
    } finally {
      fence.dispose()
    }
  })
})

describe("liveness recovery's census", () => {
  it('cannot boot a distro stopped after the reconnect, and ends on the stop verdict', async () => {
    let censusSpawned: boolean | null = null
    let arms = 0
    const { manager, dial, published } = harness('CensusDistro', async () => {})
    const runningReads = [['CensusDistro'], []]
    const verdict = await recoverWslOrcad(
      {
        distro: 'CensusDistro',
        backoff: new WslOrcadReconnectBackoff(() => 0),
        now: () => 0,
        current: () => true,
        wait: async () => {},
        publish: (status) => void published.push(status),
        ensure: (options) =>
          manager.ensure('CensusDistro', { ...options, requireRunning: running }),
        collectCensus: async () => {
          // The terminate lands once the reconnect resolved; the census dials the listener.
          noteWslDistroMayHaveStopped('CensusDistro')
          censusSpawned = await dial()
          return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
        },
        arm: async () => {
          arms += 1
        },
        readRunning: async () => ({ status: 'confirmed', distros: runningReads.shift() ?? [] })
      },
      'orcad-exited'
    )
    expect(censusSpawned).toBe(false)
    // Never armed (watch, heartbeat, backoff reset) against the stopped distro.
    expect(arms).toBe(0)
    expect(verdict).toEqual({ kind: 'distro-stopped', corroborated: false })
    expect(published.some((status) => status.state === 'ready')).toBe(false)
  })
})

describe("a no-boot connect's pairing repair", () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the repair's connect reads only id and name.
  const environment = {
    id: 'wsl:repair',
    name: 'RepairDistro'
  } as KnownRuntimeEnvironment

  it('starts no wsl.exe once its fence heard a stop', async () => {
    const deps = liveWslOrcadPairingRepairDeps('/tmp/user-data')
    const fence = openWslConnectStopFence('RepairDistro')
    holdBackgroundStopFence('RepairDistro', fence)
    try {
      noteWslDistroMayHaveStopped('RepairDistro')
      repairSpawns.guest.length = 0
      // Platform detection turns the refusal into its own failure; no wsl.exe is what counts.
      await expect(deps.readReadiness(await deps.connect(environment))).rejects.toThrow()
      expect(repairSpawns.guest).toEqual([])
    } finally {
      fence.dispose()
    }
  })

  it('reads as usual when no background sequence holds a fence', async () => {
    const deps = liveWslOrcadPairingRepairDeps('/tmp/user-data')
    repairSpawns.guest.length = 0
    await expect(deps.readReadiness(await deps.connect(environment))).rejects.toThrow()
    expect(repairSpawns.guest.length).toBeGreaterThan(0)
  })

  // Gated transports note their loops' exits as stops; a user act's repair must note nothing.
  it('is not gated inside a user act, even while a background fence heard a stop', async () => {
    const deps = liveWslOrcadPairingRepairDeps('/tmp/user-data')
    const fence = openWslConnectStopFence('RepairDistro')
    holdBackgroundStopFence('RepairDistro', fence)
    try {
      noteWslDistroMayHaveStopped('RepairDistro')
      repairSpawns.guest.length = 0
      repairSpawns.gates = 0
      await runAsWslUserAct('RepairDistro', async () => {
        await expect(deps.readReadiness(await deps.connect(environment))).rejects.toThrow()
      })
      expect(repairSpawns.guest.length).toBeGreaterThan(0)
      expect(repairSpawns.gates).toBe(0)
    } finally {
      fence.dispose()
    }
  })
})

describe('a user connect that fails', () => {
  it('stops exempting the distro from background fences once it ends', async () => {
    const fence = openWslConnectStopFence('FailDistro')
    holdBackgroundStopFence('FailDistro', fence)
    noteWslDistroMayHaveStopped('FailDistro')
    const deploying = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const manager = new WslOrcadConnectionManager({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the failing deploy never uses it.
      createTransport: () => ({}) as OrcadHostTransport,
      deployAndLaunch: async () => {
        deploying.resolve()
        await release.promise
        throw new Error('deploy failed')
      }
    })
    try {
      const connect = manager.ensure('FailDistro')
      await deploying.promise
      // In flight, the user connect may boot the distro, so the shared dials pass.
      expect(isBackgroundFenced('FailDistro')).toBe(false)
      expect(() => assertNoHeldBackgroundStop('FailDistro')).not.toThrow()
      release.resolve()
      await expect(connect).rejects.toThrow('deploy failed')
      expect(isBackgroundFenced('FailDistro')).toBe(true)
      expect(() => assertNoHeldBackgroundStop('FailDistro')).toThrow(WslDistroNotRunningError)
    } finally {
      fence.dispose()
    }
  })
})
