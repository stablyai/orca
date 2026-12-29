import { LINUX_CLI_COMMAND_NAME } from '../cli/packaged-assets/bundled-cli-launcher-path'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { resolveAdvertisedPairingEndpoint } from '../runtime/rpc/server/pairing/network/pairing-endpoint'
import { getDefaultPairingAddress } from '../runtime/rpc/server/pairing/network/pairing-network-interfaces'
import { assertServeProjectRoot, renderServePairingQr } from './serve-pairing-output'
import type { ServeReadiness, ServeReadinessOutput } from './serve-readiness'

export async function buildServePairingReadiness(
  options: {
    pairingAddress?: string | null
    noPairing?: boolean
    mobilePairing?: boolean
    grantDesktopControl?: boolean
  },
  rpc: Pick<OrcaRuntimeRpcServer, 'getWebSocketEndpoint' | 'createPairingOffer'>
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
  const offer = options.noPairing
    ? ({
        available: false,
        reason: 'disabled_by_operator',
        guidance: `Run \`${cliName} pair\` on this computer to pair a client; the server doesn't need a restart.`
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
