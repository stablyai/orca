// Which source addresses `orca serve` accepts, decided once at startup.
import { isIP } from 'node:net'
import { classifyRemotePairingHostname } from '../../../../shared/remote-runtime/pairing/remote-pairing-address'
import { resolveAdvertisedPairingHostname } from './pairing/network/pairing-endpoint'
import { isPairingWildcardHostname } from '../../../../shared/network/pairing-url'
import { classifyNetworkSource } from '../transports/websocket/source-admission/network-source-class'
import {
  PublicSourceRefusal,
  type WebSocketSourceGuard
} from '../transports/websocket/source-admission/ws-network-source-guard'
import type { DeviceEntry } from './pairing/device-entry'
import {
  ensureNetworkSourceGuardSince,
  type NetworkSourcePolicyRecord
} from './network-source-policy-store'

export type ServeNetworkSourceOptions = {
  allowPublic: boolean
  // Refuse public sources now, overriding grandfathering, remembered sightings and the pairing address.
  refusePublic?: boolean
  pairingAddress: string | null
}

export type ServeNetworkSourcePolicy =
  | { kind: 'local-only'; forced?: true }
  | { kind: 'public-allowed'; reason: 'flag' | 'paired-public' | 'pairing-address' }
  | { kind: 'grandfathered'; devices: number }

export function resolveServeNetworkSourcePolicy(args: {
  options: ServeNetworkSourceOptions
  record: NetworkSourcePolicyRecord & { guardSince: number }
  devices: readonly DeviceEntry[]
}): ServeNetworkSourcePolicy {
  if (args.options.allowPublic) {
    return { kind: 'public-allowed', reason: 'flag' }
  }
  if (args.options.refusePublic) {
    return { kind: 'local-only', forced: true }
  }
  if (args.record.allowPublicSources) {
    return { kind: 'public-allowed', reason: 'paired-public' }
  }
  if (advertisesNonLocalAddress(args.options.pairingAddress)) {
    return { kind: 'public-allowed', reason: 'pairing-address' }
  }
  // Any row from before the guard (pending offers included) may belong to a client that reaches us from a public address.
  const predating = args.devices.filter(
    (device) => device.ephemeral !== true && device.pairedAt <= args.record.guardSince
  ).length
  return predating > 0 ? { kind: 'grandfathered', devices: predating } : { kind: 'local-only' }
}

/** Hostnames resolve elsewhere, so only a loopback, LAN or Tailscale IP literal counts as local. */
function advertisesNonLocalAddress(pairingAddress: string | null): boolean {
  const hostname = resolveAdvertisedPairingHostname(pairingAddress)
  // A wildcard is no address a client can dial; offers refuse it too.
  if (hostname === null || isPairingWildcardHostname(hostname)) {
    return false
  }
  // Why: the accept-side guard's own table first, so an address it admits peers from always counts as local.
  const source = classifyNetworkSource(hostname)
  if (source !== null && source !== 'public') {
    return false
  }
  const kind = classifyRemotePairingHostname(hostname)
  // A MagicDNS name is labeled tailscale for the row's display, but a hostname resolves elsewhere, so it is not local.
  return kind === 'public' || kind === 'custom' || (kind === 'tailscale' && isIP(hostname) === 0)
}

export function describeServeNetworkSourcePolicy(
  policy: ServeNetworkSourcePolicy,
  pairingAddress: string | null
): string {
  switch (policy.kind) {
    case 'local-only':
      return policy.forced
        ? 'Accepting connections from localhost, LAN and Tailscale addresses; public addresses are refused (--refuse-public).'
        : 'Accepting connections from localhost, LAN and Tailscale addresses; public addresses are refused (restart with --allow-public to accept them).'
    case 'grandfathered':
      return `Accepting connections from any address: ${policy.devices} paired device(s) predate the public-address check and may rely on one. Once they are removed, public addresses are refused unless a paired device has connected from one or --allow-public is set; --refuse-public refuses them now.`
    case 'public-allowed':
      return policy.reason === 'flag'
        ? 'Accepting connections from any address (--allow-public).'
        : policy.reason === 'paired-public'
          ? 'Accepting connections from any address: a paired device has connected from a public address.'
          : `Accepting connections from any address: --pairing-address ${pairingAddress ?? ''} is not a localhost, LAN or Tailscale IP address.`
  }
}

/** Null when nothing is refused: not serving, loopback-only, or public addresses allowed. */
export function createServeNetworkSourceGuard(args: {
  options: ServeNetworkSourceOptions | null
  bindHost: string
  userDataPath: string
  devices: readonly DeviceEntry[]
  now?: number
  log?: (message: string) => void
}): WebSocketSourceGuard | null {
  if (!args.options || classifyNetworkSource(args.bindHost) === 'loopback') {
    return null
  }
  const policy = resolveServeNetworkSourcePolicy({
    options: args.options,
    record: ensureNetworkSourceGuardSince(args.userDataPath, args.now ?? Date.now()),
    devices: args.devices
  })
  const log = args.log ?? console.log
  log(`[runtime] ${describeServeNetworkSourcePolicy(policy, args.options.pairingAddress)}`)
  return policy.kind === 'local-only' ? new PublicSourceRefusal() : null
}
