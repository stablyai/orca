import type { OrcaRuntimeRpcServer } from '../../rpc/server/runtime-rpc'
import { installWorkerJoinHost } from './worker-join-host'

type JoinRpc = Pick<
  OrcaRuntimeRpcServer,
  | 'getE2EEKeypair'
  | 'getWebSocketEndpoint'
  | 'getServePairingAddress'
  | 'ensureNetworkExposure'
  | 'createPairingOffer'
  | 'getDeviceRegistry'
  | 'revokeMobileDevice'
  | 'revokeRuntimeAccess'
>

/** Called once the runtime RPC listens (desktop or headless serve). */
export function installWorkerJoinHostFromRpc(rpc: JoinRpc, userDataPath: string): void {
  installWorkerJoinHost({
    userDataPath,
    keypair: () => rpc.getE2EEKeypair(),
    boundEndpoint: () => rpc.getWebSocketEndpoint(),
    ensureNetworkExposure: () => rpc.ensureNetworkExposure(),
    pairingAddress: () => rpc.getServePairingAddress(),
    createCoordinatorPairingCode: () => {
      // Loopback reach: the coordinator arrives through the tunnel, which ends on 127.0.0.1.
      const offer = rpc.createPairingOffer({
        address: '127.0.0.1',
        name: 'Coordinator',
        scope: 'runtime',
        reach: 'this-computer',
        rotate: true,
        grants: []
      })
      return offer.available ? offer.pairingUrl : null
    },
    keepOnlyDevice: (deviceId) => {
      for (const device of rpc.getDeviceRegistry()?.listDevices() ?? []) {
        if (device.deviceId === deviceId) {
          continue
        }
        if (device.scope === 'mobile') {
          void rpc.revokeMobileDevice(device.deviceId)
        } else {
          rpc.revokeRuntimeAccess(device.deviceId)
        }
      }
    }
  })
}
