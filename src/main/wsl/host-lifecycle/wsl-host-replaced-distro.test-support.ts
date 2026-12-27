/** A WSL host saved by the old distro's Add, and the connect rig that reaches its replacement. */
import { vi, type Mock } from 'vitest'
import {
  encodePairingOffer,
  parsePairingCode
} from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import * as core from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations'
import { resolveEnvironmentPairingOffer } from '../../../shared/remote-runtime/host-store/runtime-environment-store-operations'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { WslOrcadDeployOptions, WslOrcadLaunch } from '../orcad/wsl-orcad-launch-contract'
import { WslOrcadConnectionManager } from '../orcad/wsl-orcad-connection'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import type { WslHostConnectRequest } from './wsl-host-connect-request'
import { WslHostStatusBoard } from './wsl-host-status-board'
import { connectWslHostForUser } from './wsl-host-user-connect'
import { spawn as spawnChild } from 'node:child_process'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { deployAndLaunchWslOrcad } from '../orcad/wsl-orcad-deploy'
import { createWslOrcadHostTransport } from '../orcad/wsl-orcad-host-transport'
import { WslHostAccountChangedError } from '../orcad/wsl-orcad-account-facts'

export const ENVIRONMENT_ID = 'wsl:ubuntu'
export const OLD_GUID = '6f1d2c3b-4a5e-4f60-8172-93a4b5c6d7e8'
export const NEW_GUID = 'c0ffee00-1234-4abc-9def-0123456789ab'
export const OLD_KEY = Buffer.alloc(32, 1).toString('base64')
export const NEW_KEY = Buffer.alloc(32, 2).toString('base64')
export const offer = (publicKeyB64: string, port: number, deviceToken: string): PairingOffer => ({
  v: 2,
  endpoint: `ws://127.0.0.1:${port}`,
  publicKeyB64,
  deviceToken
})

/**
 * A fresh distro's new server publishes a startup offer under a new key; a restored backup's
 * server is the old one, serving enrolled clients only.
 */
export function serverLaunch(
  server: 'fresh' | 'restored'
): Extract<WslOrcadLaunch, { outcome: 'ready' }> {
  const readiness: ServeReadiness = {
    runtimeId: 'runtime-new',
    boundEndpoint: null,
    advertisedEndpoint: null,
    managedWslCliReconciliation: 'settled',
    pairing:
      server === 'restored'
        ? { available: false, reason: 'disabled_by_operator', guidance: 'enrolled clients only' }
        : {
            available: true,
            url: encodePairingOffer(offer(NEW_KEY, 6800, 'new-token')),
            endpoint: 'ws://127.0.0.1:6800',
            deviceId: 'device',
            webClientUrl: null,
            scope: 'runtime',
            qr: null
          }
  }
  return {
    outcome: 'ready',
    distro: 'Ubuntu',
    distroId: NEW_GUID,
    linuxUser: 'root',
    defaultLinuxUser: null,
    port: 6800,
    fullVersion: '1.0.0',
    pid: 7,
    readiness,
    holder: 'spawned'
  }
}

/** The host as the old distro's Add saved it: its GUID (when it read one) and its server's key. */
export function seedOldDistroHost(
  userDataPath: string,
  options: { pinned?: boolean; distroId?: boolean } = {}
): void {
  const { pinned = true, distroId = true } = options
  core.addWslHostEnvironment(userDataPath, {
    id: ENVIRONMENT_ID,
    name: 'Ubuntu (WSL)',
    pairingCode: encodePairingOffer(offer(OLD_KEY, 41000, 'old-token')),
    record: {
      kind: 'wsl',
      distro: 'Ubuntu',
      ...(distroId ? { distroId: OLD_GUID } : {}),
      localPort: 41000,
      remotePort: 6800
    }
  })
  core.refreshWslHostPairing(userDataPath, ENVIRONMENT_ID, {
    pairingCode: encodePairingOffer(offer(OLD_KEY, 41000, 'old-token')),
    localPort: 41000,
    remotePort: 6800,
    ...(pinned ? { linuxUser: 'root' } : {})
  })
}

export type ReplacedDistroRig = {
  /** What the registry reads for the distro now; an Error is a failed read. */
  registry: string | null | Error
  server: 'fresh' | 'restored'
  /** Identity checks, in order, that the server leaves unanswered (0: the saved pairing's). */
  unanswered?: readonly number[]
  /** The fresh server runs under another account than the unpinned record's paired one. */
  accountChanged?: boolean
  /** Runs the real deploy against this folder as the distro's home, up to its first own process. */
  guestHome?: string
}

/** The deploy went past its check and is about to start the distro's holder. */
export class DeployWentOnError extends Error {}

function deployInGuestHome(
  home: string,
  registry: ReplacedDistroRig['registry'],
  distro: string,
  options: WslOrcadDeployOptions
) {
  const spawn: PipedProcessSpawner = (spec) => {
    const args = [...(spec.args ?? [])]
    const guest = args.slice(args.indexOf('--exec') + 1)
    return spawnChild(guest[0], guest.slice(1), {
      env: { ...process.env, HOME: home },
      stdio: 'pipe'
    })
  }
  return deployAndLaunchWslOrcad(distro, {
    ...options,
    createTransport: (target) =>
      createWslOrcadHostTransport({ target, spawn, user: null, commandLoops: false }),
    readRegistryId: async () => {
      if (registry instanceof Error) {
        throw registry
      }
      return registry
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the deploy ends at its first holder call.
    holder: {
      ensureHeld: async () => {
        throw new DeployWentOnError()
      }
    } as Partial<WslDistroHolder> as WslDistroHolder
  })
}

/** The user's Connect, through the real connection manager, against `server` in the distro now. */
export function replacedDistroConnectRig(userDataPath: string, rig: ReplacedDistroRig) {
  const { server } = rig
  const identityChecks: string[] = []
  const serverKey = server === 'fresh' ? NEW_KEY : OLD_KEY
  const deploys: WslOrcadDeployOptions[] = []
  const manager = new WslOrcadConnectionManager({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubbed deploy and bridge never use it.
    createTransport: () => ({}) as OrcadHostTransport,
    deployAndLaunch: async (distro, options) => {
      deploys.push(options)
      if (rig.guestHome) {
        return deployInGuestHome(rig.guestHome, rig.registry, distro, options)
      }
      if (rig.accountChanged && options.pairedOffer) {
        throw new WslHostAccountChangedError(distro, { uid: '1000', name: 'dev' })
      }
      return serverLaunch(server)
    },
    listen: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the connect reads only the local port.
      entry: { localPort: 41000 } as never,
      close: async () => {},
      dispose: () => {}
    }),
    recordedDistroId: async (environmentId) =>
      core.findWslHostDeployment(userDataPath, environmentId)?.distroId ?? null,
    getPairingOffer: async (environmentId) =>
      resolveEnvironmentPairingOffer(userDataPath, environmentId),
    // Only the distro's current server key completes the handshake; another reads as a foreign port.
    verifyIdentity: async (pairingOffer) => {
      identityChecks.push(parsePairingCode(pairingOffer)?.publicKeyB64 ?? '')
      if (rig.unanswered?.includes(identityChecks.length - 1)) {
        return { verdict: 'unreachable', detail: 'timed out' }
      }
      return parsePairingCode(pairingOffer)?.publicKeyB64 === serverKey
        ? { verdict: 'verified' }
        : { verdict: 'foreign', detail: 'unexpected E2EE handshake frame' }
    }
  })
  const running: Mock<() => Promise<boolean>> = vi.fn(async () => true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the user connect calls only these.
  const connector = {
    connect: (distro, { noBoot, ...options } = {}) =>
      manager.ensure(distro, noBoot ? { ...options, requireRunning: running } : options),
    forgetPairingFailures: () => {},
    get: (distro) => manager.get(distro),
    // The key the server in the distro holds now, as Add's SSH-conflict check reads it.
    readOrcadPublicKey: async () => serverKey
  } as Pick<
    WslHostConnector,
    'connect' | 'forgetPairingFailures' | 'get' | 'readOrcadPublicKey'
  > as WslHostConnector
  const pairingChanged: Mock<WslHostServiceDependencies['pairingChanged']> = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the user connect reads only these.
  const deps = {
    userDataPath: () => userDataPath,
    isEnabled: () => true,
    hasServerFiles: () => true,
    pairingChanged,
    readDistroId: async () => {
      if (rig.registry instanceof Error) {
        throw rig.registry
      }
      return rig.registry
    }
  } as Partial<WslHostServiceDependencies> as WslHostServiceDependencies
  const connect = (request: WslHostConnectRequest = {}) =>
    connectWslHostForUser(
      {
        deps,
        connector,
        removing: new Set(),
        parked: new Set(),
        board: new WslHostStatusBoard(() => {})
      },
      core.findWslHostDeployment(userDataPath, ENVIRONMENT_ID)!,
      { withdrawPendingRemoval: false, ...request }
    )
  return { connect, deploys, identityChecks, running, pairingChanged, manager }
}
