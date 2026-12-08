/** A WSL host saved by the old distro's Add, and the connect rig that reaches its replacement. */
import { vi } from 'vitest'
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
import { connectWslHostForUser } from './wsl-host-user-connect'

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

/** The host as the old distro's Add saved it: its GUID and its server's pinned key. */
export function seedOldDistroHost(userDataPath: string): void {
  core.addWslHostEnvironment(userDataPath, {
    id: ENVIRONMENT_ID,
    name: 'Ubuntu (WSL)',
    pairingCode: encodePairingOffer(offer(OLD_KEY, 41000, 'old-token')),
    record: {
      kind: 'wsl',
      distro: 'Ubuntu',
      distroId: OLD_GUID,
      localPort: 41000,
      remotePort: 6800
    }
  })
  core.refreshWslHostPairing(userDataPath, ENVIRONMENT_ID, {
    pairingCode: encodePairingOffer(offer(OLD_KEY, 41000, 'old-token')),
    localPort: 41000,
    remotePort: 6800,
    linuxUser: 'root'
  })
}

/** The user's Connect, through the real connection manager, against `server` in the distro now. */
export function replacedDistroConnectRig(
  userDataPath: string,
  registryGuid: string,
  server: 'fresh' | 'restored'
) {
  const serverKey = server === 'fresh' ? NEW_KEY : OLD_KEY
  const deploys: WslOrcadDeployOptions[] = []
  const manager = new WslOrcadConnectionManager({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubbed deploy and bridge never use it.
    createTransport: () => ({}) as OrcadHostTransport,
    deployAndLaunch: async (_distro, options) => {
      deploys.push(options)
      return serverLaunch(server)
    },
    listen: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the connect reads only the local port.
      entry: { localPort: 41000 } as never,
      close: async () => {},
      dispose: () => {}
    }),
    getPairingOffer: async (environmentId) =>
      resolveEnvironmentPairingOffer(userDataPath, environmentId),
    // Only the distro's current server key completes the handshake; another reads as a foreign port.
    verifyIdentity: async (pairingOffer) =>
      parsePairingCode(pairingOffer)?.publicKeyB64 === serverKey
        ? { verdict: 'verified' }
        : { verdict: 'foreign', detail: 'unexpected E2EE handshake frame' }
  })
  const running = vi.fn(async () => true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the user connect calls only these.
  const connector = {
    connect: (distro, { noBoot, ...options } = {}) =>
      manager.ensure(distro, noBoot ? { ...options, requireRunning: running } : options),
    forgetPairingFailures: () => {}
  } as Pick<WslHostConnector, 'connect' | 'forgetPairingFailures'> as WslHostConnector
  const pairingChanged = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the user connect reads only these.
  const deps = {
    userDataPath: () => userDataPath,
    isEnabled: () => true,
    hasServerFiles: () => true,
    pairingChanged,
    readDistroId: async () => registryGuid
  } as Partial<WslHostServiceDependencies> as WslHostServiceDependencies
  const connect = (request: WslHostConnectRequest = {}) =>
    connectWslHostForUser(
      { deps, connector, removing: new Set(), parked: new Set() },
      core.findWslHostDeployment(userDataPath, ENVIRONMENT_ID)!,
      { withdrawPendingRemoval: false, ...request }
    )
  return { connect, deploys, running, pairingChanged, manager }
}

/** The worker-backed WSL host store, run in-process on the test's profile (for `vi.mock`). */
export function inProcessWslHostStore() {
  return {
    findWslHostDeployment: async (...args: Parameters<typeof core.findWslHostDeployment>) =>
      core.findWslHostDeployment(...args),
    refreshWslHostPairing: async (...args: Parameters<typeof core.refreshWslHostPairing>) =>
      core.refreshWslHostPairing(...args),
    setWslHostDistroId: async (...args: Parameters<typeof core.setWslHostDistroId>) =>
      core.setWslHostDistroId(...args),
    setWslHostPendingStop: async (...args: Parameters<typeof core.setWslHostPendingStop>) =>
      core.setWslHostPendingStop(...args)
  }
}
