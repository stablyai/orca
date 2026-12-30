import * as z from 'zod'
import { salvagedOptional } from '../../../../../src/shared/validation/zod-salvage'
import type { RelayHostReachability } from '../../../transport/relay/relay-host-reachability'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileConnectionPath } from '../../../transport/connection/stable-logical-rpc-client'
import type { ConnectionState } from '../../../transport/connection/connection-state'

export const BRIDGE_CONNECTION_STATES = [
  'connecting',
  'handshaking',
  'connected',
  'disconnected',
  'reconnecting',
  'auth-failed'
] as const

export const BRIDGE_CONNECTION_PATHS = [
  'lan',
  'tailscale',
  'relay'
] as const satisfies readonly MobileConnectionPath[]

export const BRIDGE_RELAY_HOST_REACHABILITIES = [
  'connecting',
  'signed-out',
  'host-offline',
  'host-unresponsive',
  'credential-refused',
  'unreachable'
] as const satisfies readonly RelayHostReachability[]

// Send whole connection snapshots so lost frames cannot leave partial state; generation detects snapshots that need repair.
export const BridgeConnectionSnapshotSchema = z.object({
  state: z.enum(BRIDGE_CONNECTION_STATES),
  reconnectAttempt: z.number().int().nonnegative(),
  lastConnectedAt: z.number().nullable(),
  lastInboundAt: z.number().nullable(),
  generation: z.number().int().nonnegative().nullable(),
  // Older shells omit these; the page then reads relay with nothing pending, as it did before.
  activePath: salvagedOptional('activePath', z.enum(BRIDGE_CONNECTION_PATHS)),
  pendingPath: salvagedOptional('pendingPath', z.enum(BRIDGE_CONNECTION_PATHS).nullable()),
  relayHostReachability: salvagedOptional(
    'relayHostReachability',
    z.enum(BRIDGE_RELAY_HOST_REACHABILITIES)
  ),
  pairingRejected: salvagedOptional('pairingRejected', z.boolean())
})

export type BridgeConnectionSnapshot = z.infer<typeof BridgeConnectionSnapshotSchema>

/** The shell's whole view of its client; `state` is the event's, which a getter can outrun. */
export function readBridgeConnectionSnapshot(
  client: RpcClient,
  state?: ConnectionState
): BridgeConnectionSnapshot {
  return {
    state: state ?? client.getState(),
    reconnectAttempt: client.getReconnectAttempt(),
    lastConnectedAt: client.getLastConnectedAt(),
    lastInboundAt: client.getLastInboundAt?.() ?? null,
    generation: client.getGeneration?.() ?? null,
    activePath: client.getActivePath?.(),
    pendingPath: client.getPendingPath?.(),
    relayHostReachability: client.getRelayHostReachability?.(),
    pairingRejected: client.isPairingRejected?.()
  }
}

export type BridgeConnectionPathSource = {
  getActivePath: () => MobileConnectionPath
  getPendingPath: () => MobileConnectionPath | null
  getRelayHostReachability: () => RelayHostReachability
  isPairingRejected: () => boolean
  onConnectionPathChange: (listener: () => void) => () => void
}
