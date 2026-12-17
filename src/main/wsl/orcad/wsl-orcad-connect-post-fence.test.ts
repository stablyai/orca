// E9: a no-boot (background) connect's stop fence used to end with its deploy, so the listener's
// dials (pairing check, recovery's census) and a pairing repair could boot a distro stopped later.
import { PassThrough } from 'node:stream'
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
import { openWslConnectStopFence, whileBackgroundFenced } from './wsl-orcad-connect-stop-fence'
import {
  assertBackgroundStillRunning,
  assertNoHeldBackgroundStop,
  holdBackgroundStopFence,
  isBackgroundFenced,
  noteBackgroundSpawnDiedUnasked
} from './wsl-orcad-background-stop-fences'
import type { WslOrcadConnection } from './wsl-orcad-connection-types'
import { WslOrcadLivenessSupervisor } from './wsl-orcad-liveness-supervisor'
import { runAsWslUserAct } from '../discovery/wsl-user-act-scope'
import {
  WslDistroNotRunningError,
  WslDistroUnverifiableConnectError
} from './wsl-orcad-connection-errors'
import { WslOrcadConnectionManager } from './wsl-orcad-connection'
import type { WslOrcadConnectionStatus } from './wsl-orcad-connection-status'
import type { WslOrcadLaunch } from './wsl-orcad-launch-contract'
import { recoverWslOrcad } from './wsl-orcad-liveness-recovery'
import { liveWslOrcadPairingRepairDeps } from './wsl-orcad-pairing-repair'
import { WslOrcadReconnectBackoff } from './wsl-orcad-reconnect-backoff'

// The running read that follows an unasked wsl.exe death: answered at once, no confirm window.
const deathCheck = vi.hoisted(
  (): { answer: 'running' | 'stopped' | 'unverifiable'; distros: string[] } => ({
    answer: 'stopped',
    distros: []
  })
)
vi.mock('./wsl-orcad-background-death-check', () => ({
  confirmWslDistroRunsPastDeath: async (distro: string) => {
    deathCheck.distros.push(distro)
    return deathCheck.answer
  }
}))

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
  const channels: RemoteCommandChannel[] = []
  const transport: OrcadHostTransport = {
    // Records the wsl.exe a dial would start; its channel stands in for that wsl.exe.
    exec: async (command): Promise<RemoteCommandChannel> => {
      spawned.push(command)
      const channel = fakeChannel()
      channels.push(channel)
      return channel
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
  /** `wsl --terminate` kills the latest dial's wsl.exe; its stop note has not landed yet. */
  const killLastDial = (): void => {
    channels.at(-1)?.emit('exit', 1, null)
  }
  return { manager, spawned, dial, published, killLastDial }
}

function fakeChannel(): RemoteCommandChannel {
  return Object.assign(new PassThrough(), {
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    close: () => {}
  })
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

  it('proves the distro runs before it reads, past a dial the terminate killed', async () => {
    deathCheck.answer = 'stopped'
    const deps = liveWslOrcadPairingRepairDeps('/tmp/user-data')
    const fence = openWslConnectStopFence('RepairDistro')
    holdBackgroundStopFence('RepairDistro', fence)
    try {
      noteBackgroundSpawnDiedUnasked('RepairDistro')
      repairSpawns.guest.length = 0
      await expect(deps.readReadiness(await deps.connect(environment))).rejects.toBeInstanceOf(
        WslDistroNotRunningError
      )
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

// QA (#72048 c4/c5/c6b): `wsl --terminate` kills the in-flight wsl.exe first; its caller woke and
// started the next one 1-100 ms before the stop note. The death itself must hold the next spawn.
describe('a background wsl.exe killed before its stop note', () => {
  it('holds the next pairing dial after the deploy until the distro proves it runs', async () => {
    deathCheck.answer = 'stopped'
    deathCheck.distros.length = 0
    let redialed: boolean | null = null
    const { manager, spawned, killLastDial } = harness('KillPairDistro', async (dial) => {
      expect(await dial()).toBe(true)
      killLastDial()
      redialed = await dial()
    })
    await expect(
      manager.ensure('KillPairDistro', { requireRunning: running })
    ).rejects.toBeInstanceOf(WslDistroNotRunningError)
    expect(redialed).toBe(false)
    expect(spawned).toHaveLength(1)
    expect(deathCheck.distros).toEqual(['KillPairDistro'])
  })

  it('lets the next dial go once the running read still names the distro', async () => {
    deathCheck.answer = 'running'
    deathCheck.distros.length = 0
    let redialed: boolean | null = null
    let again: boolean | null = null
    const { manager, killLastDial } = harness('AliveDistro', async (dial) => {
      await dial()
      killLastDial()
      redialed = await dial()
      again = await dial()
    })
    await expect(manager.ensure('AliveDistro', { requireRunning: running })).resolves.toMatchObject(
      {
        distro: 'AliveDistro'
      }
    )
    expect(redialed).toBe(true)
    expect(again).toBe(true)
    // One read for the one death: a running answer clears it, and it trips nothing.
    expect(deathCheck.distros).toEqual(['AliveDistro'])
  })

  it('does not arm recovery after a census dial the terminate killed', async () => {
    deathCheck.answer = 'stopped'
    let arms = 0
    let spawnedAfterKill = 0
    const { manager, spawned, dial, killLastDial } = harness('KillCensusDistro', async () => {})
    const runningReads = [['KillCensusDistro']]
    const verdict = await recoverWslOrcad(
      {
        distro: 'KillCensusDistro',
        backoff: new WslOrcadReconnectBackoff(() => 0),
        now: () => 0,
        current: () => true,
        wait: async () => {},
        publish: () => {},
        ensure: (options) =>
          manager.ensure('KillCensusDistro', { ...options, requireRunning: running }),
        collectCensus: async () => {
          await dial()
          killLastDial()
          spawnedAfterKill = spawned.length
          return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
        },
        arm: async () => {
          arms += 1
          await dial()
        },
        readRunning: async () => ({ status: 'confirmed', distros: runningReads.shift() ?? [] })
      },
      'orcad-exited'
    )
    expect(arms).toBe(0)
    expect(spawned).toHaveLength(spawnedAfterKill)
    expect(verdict).toEqual({ kind: 'distro-stopped', corroborated: false })
  })

  it('fails a no-boot connect whose only pairing dial the terminate killed', async () => {
    deathCheck.answer = 'stopped'
    deathCheck.distros.length = 0
    const { manager, spawned, published, killLastDial } = harness(
      'LastDialDistro',
      async (dial) => {
        await dial()
        // No redial follows: only the connect's own check before it publishes can catch it.
        killLastDial()
      }
    )
    await expect(
      manager.ensure('LastDialDistro', { requireRunning: running })
    ).rejects.toBeInstanceOf(WslDistroNotRunningError)
    expect(spawned).toHaveLength(1)
    expect(deathCheck.distros).toEqual(['LastDialDistro'])
    expect(published.some((status) => status.state === 'ready')).toBe(false)
  })

  it('publishes no ready host when the arm lost a wsl.exe to the terminate', async () => {
    deathCheck.answer = 'stopped'
    const published: WslOrcadConnectionStatus[] = []
    const { manager } = harness('PostArmDistro', async () => {})
    const runningReads = [['PostArmDistro']]
    const verdict = await recoverWslOrcad(
      {
        distro: 'PostArmDistro',
        backoff: new WslOrcadReconnectBackoff(() => 0),
        now: () => 0,
        current: () => true,
        wait: async () => {},
        publish: (status) => void published.push(status),
        ensure: (options) =>
          manager.ensure('PostArmDistro', { ...options, requireRunning: running }),
        collectCensus: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
        // The arm's last read died unasked; only recovery's check after arm sees it.
        arm: async () => noteBackgroundSpawnDiedUnasked('PostArmDistro'),
        readRunning: async () => ({ status: 'confirmed', distros: runningReads.shift() ?? [] })
      },
      'orcad-exited'
    )
    expect(published.some((status) => status.state === 'ready')).toBe(false)
    expect(verdict).toEqual({ kind: 'distro-stopped', corroborated: false })
  })

  it("opens no watch and no holder after recovery's identity read the terminate killed", async () => {
    const run = await killDuringArm('KillArmDistro', 'identity', 'recovery')
    // Recovery reconnected and reached arm, whose identity read the terminate killed.
    expect(run.published).toContain('reconnecting')
    expect(run.killed).toBe(true)
    expect(run.watches).toBe(0)
    expect(run.holders).toBe(0)
    expect(run.published).not.toContain('ready')
  })

  it("drops the watch, and opens no holder, after recovery's watch probe the terminate killed", async () => {
    const run = await killDuringArm('KillWatchDistro', 'watch', 'recovery')
    expect(run.killed).toBe(true)
    expect(run.watches).toBe(1)
    expect(run.watchCloses).toBe(1)
    expect(run.holders).toBe(0)
    expect(run.published).not.toContain('ready')
  })

  it("opens no watch after a no-boot connect's identity read the terminate killed", async () => {
    const run = await killDuringArm('KillConnectDistro', 'identity', 'no-boot connect')
    expect(run.connectError).toBeInstanceOf(WslDistroNotRunningError)
    expect(run.watches).toBe(0)
    expect(run.holders).toBe(0)
    // The stop is liveness's verdict too: published, and the deployed listener retired.
    expect(run.published).toContain('distro-stopped')
    expect(run.retires).toBe(1)
  })
})

/**
 * A supervised distro whose arm loses a wsl.exe to a terminate (no stop note yet): recovery's arm
 * after orcad was replaced, or a no-boot connect's arm under its connector's held fence.
 */
async function killDuringArm(
  distro: string,
  at: 'identity' | 'watch',
  via: 'recovery' | 'no-boot connect'
) {
  deathCheck.answer = 'stopped'
  const connection: WslOrcadConnection = {
    distro,
    environmentId: `wsl:${distro}`,
    localPort: 4000,
    remotePort: 5000,
    fullVersion: '1.0.0',
    pid: 1,
    linuxUser: null,
    defaultLinuxUser: null,
    pairingOffer: '',
    deferredUpdate: null,
    close: async () => {}
  }
  let clock = 0
  let arming = false
  let replaced = false
  const run: {
    killed: boolean
    watches: number
    watchCloses: number
    holders: number
    retires: number
    connectError: unknown
  } = { killed: false, watches: 0, watchCloses: 0, holders: 0, retires: 0, connectError: null }
  let exitWatch: (code: number | null) => void = () => {}
  const published: WslOrcadConnectionStatus['state'][] = []
  const kill = (): void => {
    // The wsl.exe died unasked: the terminate's first sign, before any stop note.
    noteBackgroundSpawnDiedUnasked(distro)
    run.killed = true
  }
  const supervisor = new WslOrcadLivenessSupervisor({
    manager: {
      ensure: async () => connection,
      get: () => connection,
      publish: (_distro, status) => published.push(status.state),
      close: async () => {},
      retireListener: async () => {
        run.retires += 1
      }
    },
    // A no-boot connect's refused arm gives the verdict itself, with no further liveness read.
    readRunning: () =>
      arming && via === 'no-boot connect'
        ? new Promise<never>(() => {})
        : Promise.resolve({ status: 'confirmed', distros: run.killed ? [] : [distro] }),
    readIdentity: async () => {
      if (arming && via === 'recovery' && !replaced) {
        // The verify after the watch fired: orcad was replaced, so liveness recovers.
        replaced = true
        return { distroInstance: 'boot-1', orcad: 'orcad-2' }
      }
      if (arming && at === 'identity') {
        kill()
        return null
      }
      return { distroInstance: 'boot-1', orcad: 'orcad-1' }
    },
    openWatch: async () => {
      if (!arming) {
        return {
          signal: 'ready',
          onExit: (listener) => {
            exitWatch = listener
          },
          close: () => {},
          proving: () => true
        }
      }
      run.watches += 1
      if (at === 'watch') {
        kill()
      }
      return {
        signal: 'ready',
        onExit: () => {},
        close: () => {
          run.watchCloses += 1
        },
        proving: () => true
      }
    },
    ensureHolder: async () => {
      if (arming) {
        run.holders += 1
      }
    },
    assertStillRunning: assertBackgroundStillRunning,
    collectCensus: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    hasUserVisibleWork: () => true,
    deferUntilRunning: () => {},
    monotonicNow: () => clock,
    // Settle and backoff waits fire at once; heartbeats never.
    schedule: (delayMs, task) => {
      let cancelled = false
      if (delayMs < 30_000) {
        queueMicrotask(() => {
          if (!cancelled) {
            clock += delayMs
            task()
          }
        })
      }
      return { cancel: () => (cancelled = true) }
    },
    random: () => 0
  })
  await supervisor.connect(distro)
  arming = true
  if (via === 'recovery') {
    exitWatch(1)
    await vi.waitFor(() => expect(published).toContain('distro-stopped'))
  } else {
    await whileBackgroundFenced(distro, () =>
      supervisor.connect(distro, { requireRunning: async () => true })
    ).catch((error: unknown) => {
      run.connectError = error
    })
  }
  await supervisor.dispose()
  return { ...run, published }
}

/** A supervisor whose background arm's rechecks the test answers, one by one. */
function supervisedWithRechecks(distro: string, ensureError?: Error) {
  const connection: WslOrcadConnection = {
    distro,
    environmentId: `wsl:${distro}`,
    localPort: 4000,
    remotePort: 5000,
    fullVersion: '1.0.0',
    pid: 1,
    linuxUser: null,
    defaultLinuxUser: null,
    pairingOffer: '',
    deferredUpdate: null,
    close: async () => {}
  }
  let clock = 0
  let orcad = 'orcad-1'
  const watches: { closes: number; exit: (code: number | null) => void }[] = []
  const rechecks: PromiseWithResolvers<void>[] = []
  let runningReads = 0
  let ensures = 0
  const supervisor = new WslOrcadLivenessSupervisor({
    manager: {
      // Only the first connect deploys when `ensureError` is set; later ones fail with it.
      ensure: async () => {
        ensures += 1
        if (ensureError && ensures > 1) {
          throw ensureError
        }
        return connection
      },
      get: () => connection,
      publish: () => {},
      close: async () => {},
      retireListener: async () => {}
    },
    readRunning: async () => {
      runningReads += 1
      return { status: 'confirmed', distros: [distro] }
    },
    readIdentity: async () => ({ distroInstance: 'boot-1', orcad }),
    openWatch: async () => {
      const watch = { closes: 0, exit: (_code: number | null) => {} }
      watches.push(watch)
      return {
        signal: 'ready',
        onExit: (listener) => {
          watch.exit = listener
        },
        close: () => {
          watch.closes += 1
        },
        proving: () => true
      }
    },
    assertStillRunning: () => {
      const recheck = Promise.withResolvers<void>()
      rechecks.push(recheck)
      return recheck.promise
    },
    collectCensus: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
    hasUserVisibleWork: () => true,
    deferUntilRunning: () => {},
    monotonicNow: () => clock,
    schedule: (delayMs, task) => {
      let cancelled = false
      if (delayMs < 30_000) {
        queueMicrotask(() => {
          if (!cancelled) {
            clock += delayMs
            task()
          }
        })
      }
      return { cancel: () => (cancelled = true) }
    },
    random: () => 0
  })
  return {
    supervisor,
    watches,
    rechecks,
    runningReads: () => runningReads,
    replaceOrcad: () => {
      orcad = 'orcad-2'
    }
  }
}

describe("a background arm's refused recheck", () => {
  it("leaves a newer user connect's watch alone", async () => {
    const run = supervisedWithRechecks('GenerationDistro')
    await run.supervisor.connect('GenerationDistro')
    // orcad was replaced: recovery reconnects and arms, holding at its recheck past the watch.
    run.replaceOrcad()
    run.watches[0].exit(1)
    await vi.waitFor(() => expect(run.rechecks).toHaveLength(1))
    run.rechecks[0].resolve()
    await vi.waitFor(() => expect(run.rechecks).toHaveLength(2))
    // The user connects meanwhile and arms its own watch.
    await run.supervisor.connect('GenerationDistro')
    const userWatch = run.watches.at(-1)
    // Recovery's held read then comes back unverifiable.
    run.rechecks[1].reject(new WslDistroUnverifiableConnectError('GenerationDistro'))
    await vi.waitFor(() => expect(run.runningReads()).toBeGreaterThan(0))
    expect(userWatch?.closes).toBe(0)
    await run.supervisor.dispose()
  })

  it('has a no-boot connect hand the server it deployed to a liveness verify', async () => {
    const run = supervisedWithRechecks('NoBootArmDistro')
    const connect = run.supervisor.connect('NoBootArmDistro', {
      requireRunning: async () => true
    })
    await vi.waitFor(() => expect(run.rechecks).toHaveLength(1))
    run.rechecks[0].resolve()
    await vi.waitFor(() => expect(run.rechecks).toHaveLength(2))
    const reads = run.runningReads()
    run.rechecks[1].reject(new WslDistroUnverifiableConnectError('NoBootArmDistro'))
    await expect(connect).rejects.toBeInstanceOf(WslDistroUnverifiableConnectError)
    // The refused arm dropped its watch, and liveness verifies rather than leave orcad unwatched.
    expect(run.watches[0].closes).toBe(1)
    await vi.waitFor(() => expect(run.runningReads()).toBeGreaterThan(reads))
    await run.supervisor.dispose()
  })

  it("rethrows a failed update's own error when the incumbent's re-arm is refused", async () => {
    const updateError = new Error('update rejected')
    const run = supervisedWithRechecks('IncumbentDistro', updateError)
    await run.supervisor.connect('IncumbentDistro')
    const connect = run.supervisor.connect('IncumbentDistro', {
      requireRunning: async () => true
    })
    // The incumbent's arm rechecks past its identity read, and comes back unverifiable.
    await vi.waitFor(() => expect(run.rechecks).toHaveLength(1))
    const reads = run.runningReads()
    run.rechecks[0].reject(new WslDistroUnverifiableConnectError('IncumbentDistro'))
    await expect(connect).rejects.toBe(updateError)
    await vi.waitFor(() => expect(run.runningReads()).toBeGreaterThan(reads))
    await run.supervisor.dispose()
  })
})
