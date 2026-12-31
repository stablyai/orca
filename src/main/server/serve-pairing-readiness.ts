import { LINUX_CLI_COMMAND_NAME } from '../cli/packaged-assets/bundled-cli-launcher-path'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { resolveAdvertisedPairingEndpoint } from '../runtime/rpc/server/pairing/network/pairing-endpoint'
import { getDefaultPairingAddress } from '../runtime/rpc/server/pairing/network/pairing-network-interfaces'
import { assertServeProjectRoot, renderServePairingQr } from './serve-pairing-output'
import type { ServeReadiness, ServeReadinessOutput } from './serve-readiness'
import {
  isWorkerRole,
  setWorkerRole,
  WORKER_ROLE_PAIRING_GUIDANCE
} from '../runtime/orchestration/worker-join/worker-role'
import { joinsAsWorker } from '../runtime/orchestration/worker-join/worker-join-state'
import { startServeBootstrapPairing } from './serve-bootstrap-pairing'

export async function buildServePairingReadiness(
  options: {
    pairingAddress?: string | null
    noPairing?: boolean
    mobilePairing?: boolean
    grantDesktopControl?: boolean
  },
  rpc: Pick<
    OrcaRuntimeRpcServer,
    'getWebSocketEndpoint' | 'createPairingOffer' | 'getDeviceRegistry' | 'getE2EEPublicKey'
  >,
  userDataPath: string | null
): Promise<Pick<ServeReadiness, 'boundEndpoint' | 'advertisedEndpoint' | 'pairing'>> {
  const boundEndpoint = rpc.getWebSocketEndpoint()
  // A phone can't dial the loopback a wildcard bind advertises; pick the address `orca pair --mobile` would.
  const pairingAddress =
    options.pairingAddress ||
    (options.mobilePairing && boundEndpoint
      ? // Interface discovery can throw (ERR_SYSTEM_ERROR); readiness must still publish.
        await getDefaultPairingAddress(new URL(boundEndpoint).hostname).catch(() => null)
      : null)
  const advertised = boundEndpoint
    ? resolveAdvertisedPairingEndpoint(boundEndpoint, pairingAddress)
    : null
  const cliName = process.platform === 'linux' ? LINUX_CLI_COMMAND_NAME : 'orca'
  // A worker pairs only with its coordinator, so it never mints an offer (it would land in logs). A
  // joined worker restarting is one before its tunnel is up: decide that before anything is minted.
  if (await joinsAsWorker(userDataPath)) {
    setWorkerRole(true)
  }
  if (!isWorkerRole()) {
    // A broken install link must not stop the server; it only stays unpaired.
    await startServeBootstrapPairing(rpc, userDataPath).catch((error: unknown) =>
      console.warn(`[serve] Bootstrap pairing skipped: ${String(error)}`)
    )
  }
  const offer = options.noPairing
    ? ({
        available: false,
        reason: 'disabled_by_operator',
        guidance: `To pair later without restarting, run \`${cliName} pair\`.`
      } as const)
    : isWorkerRole()
      ? ({
          available: false,
          reason: 'role_worker',
          guidance: WORKER_ROLE_PAIRING_GUIDANCE
        } as const)
      : rpc.createPairingOffer({
          address: pairingAddress,
          name: `${options.mobilePairing ? 'Mobile' : 'CLI'} ${new Date().toLocaleDateString()}`,
          scope: options.mobilePairing ? 'mobile' : 'runtime',
          grants: options.grantDesktopControl ? ['desktop-control'] : []
        })

  return {
    boundEndpoint,
    advertisedEndpoint: advertised?.ok ? advertised.endpoint : null,
    pairing: offer.available
      ? {
          available: true,
          url: offer.pairingUrl,
          endpoint: offer.endpoint,
          deviceId: offer.deviceId,
          webClientUrl: offer.webClientUrl,
          scope: options.mobilePairing ? 'mobile' : 'runtime',
          qr: options.mobilePairing ? await renderServePairingQr(offer.pairingUrl) : null
        }
      : offer
  }
}

export function servePublishMode(options: {
  recipeJson?: boolean
  projectRoot?: string | null
  json?: boolean
}): ServeReadinessOutput {
  return options.recipeJson && options.projectRoot
    ? { mode: 'recipe-json', projectRoot: assertServeProjectRoot(options.projectRoot) }
    : { mode: options.json ? 'json' : 'human' }
}
