/** ORCA_E2E_FAKE_WSL_HOSTS maps fake distros directly to a headless server pairing so any CI OS can test WSL host UI without wsl.exe. */
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import type { WslHostConnector } from './wsl-host-connector-contract'
import type {
  WslOrcadConnection,
  WslOrcadConnectionDependencies
} from '../../orcad/connection/wsl-orcad-connection-types'
import type {
  WslOrcadConnectIntent,
  WslOrcadConnectionStatus
} from '../../orcad/connection/wsl-orcad-connection-status'
import { defaultWslOrcadEnvironmentId } from '../../orcad/wsl-orcad-environment-id'
import {
  stopWslHostServer,
  wslHostRuntimeStopSteps,
  type WslHostRuntimeAccess
} from '../add-and-remove/wsl-host-server-stop'

// Lazy: eager zod chains survive tree-shaking, so module-level schemas would ship in release builds.
const fakeDistrosSchema = () =>
  z.array(
    z.object({
      name: z.string().min(1),
      state: z.enum(['running', 'stopped']),
      version: z.union([z.literal(1), z.literal(2)])
    })
  )

const fakeWslHostsSchema = () =>
  z.object({
    distros: fakeDistrosSchema(),
    /** Re-read on every listing, so a test can register a distro while the app runs, or stop one:
     *  a distro marked `stopped` loses its bridge, and only a booting connect starts it again. */
    distrosFile: z.string().optional(),
    pairingCode: z.string().min(1),
    /** Each distro the fake is asked to start, one per line, so e2e can prove nothing respawns. */
    connectLogFile: z.string().optional(),
    /** `missing` stands in for a build shipped without the orcad template. */
    serverFiles: z.enum(['present', 'missing']).optional(),
    /** A stop the fake does not report, as when liveness sees only a quick reboot: a runtime call must. */
    stopSilently: z.boolean().optional()
  })

type FakeWslHostsConfig = z.infer<ReturnType<typeof fakeWslHostsSchema>>

export function readFakeWslHostsConfig(
  raw = process.env.ORCA_E2E_FAKE_WSL_HOSTS
): FakeWslHostsConfig | null {
  if (!raw) {
    return null
  }
  return fakeWslHostsSchema().parse(JSON.parse(raw))
}

export function createFakeWslHostConnector(
  config: FakeWslHostsConfig,
  onChange: NonNullable<WslOrcadConnectionDependencies['onChange']>,
  options: {
    isKnownDistro: (distro: string) => boolean | Promise<boolean>
    runtime: WslHostRuntimeAccess
  }
): WslHostConnector {
  const offer = parsePairingCode(config.pairingCode)
  const port = offer ? Number(new URL(offer.endpoint).port) : 0
  const active = new Map<string, WslOrcadConnection>()
  const key = (distro: string): string => distro.toLowerCase()
  const readDistros = (): z.infer<ReturnType<typeof fakeDistrosSchema>> =>
    config.distrosFile
      ? fakeDistrosSchema().parse(JSON.parse(readFileSync(config.distrosFile, 'utf8')))
      : config.distros
  // Only a distros file can stop a distro, so fixed listings keep their always-running hosts.
  const isStopped = (distro: string): boolean =>
    Boolean(config.distrosFile) &&
    readDistros().some((entry) => key(entry.name) === key(distro) && entry.state === 'stopped')
  const dropBridge = (distro: string, status: WslOrcadConnectionStatus): void => {
    if (active.delete(key(distro))) {
      onChange(distro, null, status)
    }
  }
  const connect = async (
    distro: string,
    intent?: WslOrcadConnectIntent
  ): Promise<WslOrcadConnection> => {
    // Same guard as the real connector: nothing starts for a host that is gone.
    if (!(await options.isKnownDistro(distro))) {
      throw new Error(`${distro} is no longer a WSL host; Orca will not start anything for it.`)
    }
    if (isStopped(distro)) {
      if (intent?.noBoot || !config.distrosFile) {
        throw new Error(`${distro} is not running.`)
      }
      // A booting connect starts the distro, as wsl.exe would; atomic so no read sees half a file.
      // Own temp name: the test also stages distros.json writes beside it.
      const tmp = `${config.distrosFile}.${process.pid}.tmp`
      writeFileSync(
        tmp,
        JSON.stringify(
          readDistros().map((entry) =>
            key(entry.name) === key(distro) ? { ...entry, state: 'running' } : entry
          )
        )
      )
      renameSync(tmp, config.distrosFile)
    }
    if (config.connectLogFile) {
      appendFileSync(config.connectLogFile, `${distro}\n`)
    }
    onChange(distro, null, { state: 'connecting' })
    const connection: WslOrcadConnection = {
      distro,
      environmentId: defaultWslOrcadEnvironmentId(distro),
      localPort: port,
      remotePort: port,
      fullVersion: 'e2e',
      pid: null,
      linuxUser: null,
      defaultLinuxUser: null,
      pairingOffer: config.pairingCode,
      deferredUpdate: null,
      close: async () => {
        active.delete(key(distro))
      }
    }
    active.set(key(distro), connection)
    onChange(distro, connection, { state: 'ready', census: null })
    return connection
  }
  return {
    listDistros: async () =>
      readDistros().map((distro, index) => ({
        ...distro,
        id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
      })),
    startForAdd: async () => {},
    readOrcadPublicKey: async () => null,
    connect,
    get: (distro) => active.get(key(distro)) ?? null,
    isReachable: async (distro) => !isStopped(distro) && active.has(key(distro)),
    isConnecting: () => false,
    isSettling: () => false,
    // A running fake distro's missing server is reachable by a reconnect; a stopped one's bridge is gone.
    reachability: async (distro) => {
      if (isStopped(distro)) {
        // As production liveness reports a stopped distro's lost bridge, unless told to stay quiet.
        dropBridge(
          distro,
          config.stopSilently
            ? { state: 'closed' }
            : { state: 'distro-stopped', terminals: 'exited', recovering: false }
        )
        return 'stopped'
      }
      return active.has(key(distro)) ? 'available' : 'unreachable'
    },
    disconnect: async (distro) => dropBridge(distro, { state: 'closed' }),
    // Use real terminal RPCs against the headless fixture server for removal proof; fake only decommission.
    stopServer: async (distro, environmentId, stopOptions) => {
      // As the real connector: the fake distro always runs, so an unbridged server is reconnected
      // to stop it, rather than read as stopped (a re-enable connects nothing).
      if (!active.get(key(distro))) {
        await connect(distro)
      }
      return stopWslHostServer({
        ...wslHostRuntimeStopSteps(options.runtime, environmentId),
        refuseFirstFor: stopOptions?.toRestart ? 'restart' : 'remove',
        closeBridge: async () => {
          if (active.delete(key(distro))) {
            onChange(distro, null, { state: 'closed' })
          }
        },
        decommission: async () => ({
          outcome: 'decommissioned',
          version: 'e2e',
          retirement: 'retired'
        })
      })
    },
    resolveDistroName: async (distro) => distro,
    releaseHolder: async () => {},
    adoptHolders: async () => {},
    dispose: async () => {
      active.clear()
    }
  }
}
