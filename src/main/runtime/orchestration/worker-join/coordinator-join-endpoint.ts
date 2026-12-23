import { classifyRemotePairingHostname } from '../../../../shared/remote-runtime/pairing/remote-pairing-address'
import type { CoordinatorJoinEndpoint } from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { WORKER_JOIN_ERROR_CODES } from '../../../../shared/orchestration/worker-join/worker-join-methods'
import { getPairingNetworkInterfaces } from '../../rpc/server/pairing/network/pairing-network-interfaces'
import { OrchestrationError } from '../orchestration-error'
import { workerJoinHost } from './worker-join-host'

const MAX_ADDRESSES = 4

function hostnameOf(address: string): string {
  try {
    return new URL(address.includes('://') ? address : `ws://${address}`).hostname.replace(
      /^\[|\]$/g,
      ''
    )
  } catch {
    return address
  }
}

/** Join links name private addresses only; the worker checks the same rule before it dials. */
export function isPrivateJoinAddress(address: string): boolean {
  const kind = classifyRemotePairingHostname(hostnameOf(address))
  return kind === 'lan' || kind === 'tailscale'
}

/** Where joined workers dial: `--pairing-address` when given, else this machine's private
 *  addresses. Refuses public ones: join links are for private networks only. */
export async function resolveCoordinatorJoinEndpoint(
  _runtime?: unknown
): Promise<CoordinatorJoinEndpoint> {
  const host = workerJoinHost()
  // A join link is the owner's choice to be reached from the network, as sharing this computer is.
  await host?.ensureNetworkExposure()
  const keypair = host?.keypair()
  const bound = host?.boundEndpoint()
  if (!host || !keypair || !bound) {
    throw new OrchestrationError(
      'worker_join_unavailable',
      'This Orca is not serving yet, so it cannot mint join links. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const listener = new URL(bound)
  const pinned = host.pairingAddress()
  const candidates = pinned
    ? [hostnameOf(pinned)]
    : (await getPairingNetworkInterfaces(listener.hostname.replace(/^\[|\]$/g, ''))).map(
        (entry) => entry.address
      )
  const addresses = [...new Set(candidates.filter(isPrivateJoinAddress))].slice(0, MAX_ADDRESSES)
  if (addresses.length === 0) {
    throw new OrchestrationError(
      WORKER_JOIN_ERROR_CODES.publicAddress,
      'This Orca has no private (LAN or Tailscale) address workers could reach, and join links never use public ones. Start it with --pairing-address <private address>. No effects were applied.',
      { effectsApplied: false }
    )
  }
  return { addresses, port: Number(listener.port), publicKeyB64: keypair.publicKeyB64 }
}
