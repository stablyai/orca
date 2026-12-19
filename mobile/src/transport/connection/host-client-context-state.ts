import type { RpcClient } from '../rpc/rpc-client-contract'
import type { HostClientOpenRegistry } from './host-client-open-registry'
import type { HostClientStoreEntry } from './host-entry-opener'
import type { RelayHostReachability } from '../relay/relay-host-reachability'
import type { MobileConnectionPath, StableLogicalRpcClient } from './stable-logical-rpc-client'
import type { ConnectionState } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'

export type CloseEntryOptions = {
  forgetPrimedHost: boolean
  preserveAcquisitions: boolean
}

export function notifyHostStateListeners(
  listeners: Map<string, Set<(state: ConnectionState) => void>>,
  hostId: string,
  state: ConnectionState
): void {
  for (const listener of listeners.get(hostId) ?? []) {
    listener(state)
  }
}

export function notifyAllHostListeners(listeners: Set<() => void>): void {
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeHostStateListener(
  listeners: Map<string, Set<(state: ConnectionState) => void>>,
  hostId: string,
  listener: (state: ConnectionState) => void
): () => void {
  let hostListeners = listeners.get(hostId)
  if (!hostListeners) {
    hostListeners = new Set()
    listeners.set(hostId, hostListeners)
  }
  hostListeners.add(listener)
  return () => {
    hostListeners.delete(listener)
    if (hostListeners.size === 0) {
      listeners.delete(hostId)
    }
  }
}

export function subscribeAllHostListener(
  listeners: Set<() => void>,
  listener: () => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function listHostClients(
  entries: ReadonlyMap<string, { client: RpcClient }>
): { hostId: string; client: RpcClient }[] {
  return [...entries].map(([hostId, entry]) => ({ hostId, client: entry.client }))
}

export function bumpHostPreferenceRevision(revisions: Map<string, number>, hostId: string): void {
  revisions.set(hostId, (revisions.get(hostId) ?? 0) + 1)
}

export function syncDisabledAutoConnectHost(
  disabledHosts: Set<string>,
  hostId: string,
  autoConnect: boolean | undefined
): void {
  if (autoConnect === false) {
    disabledHosts.add(hostId)
  } else {
    disabledHosts.delete(hostId)
  }
}

export function primeHostProfiles(
  cache: Map<string, HostProfile>,
  hosts: HostProfile[],
  disabledHosts?: Set<string>,
  preferenceRevisions?: Map<string, number>
): void {
  for (const host of hosts) {
    cache.set(host.id, host)
    if (disabledHosts) {
      syncDisabledAutoConnectHost(disabledHosts, host.id, host.autoConnect)
    }
    if (preferenceRevisions) {
      bumpHostPreferenceRevision(preferenceRevisions, host.id)
    }
  }
}

export function applyPrimedHostAutoConnect(
  cache: Map<string, HostProfile>,
  disabledHosts: Set<string>,
  preferenceRevisions: Map<string, number>,
  hostId: string,
  autoConnect: boolean | undefined
): boolean | undefined {
  const primed = cache.get(hostId)
  if (autoConnect !== undefined) {
    syncDisabledAutoConnectHost(disabledHosts, hostId, autoConnect)
    bumpHostPreferenceRevision(preferenceRevisions, hostId)
    if (primed) {
      cache.set(hostId, { ...primed, autoConnect })
    }
  }
  return autoConnect ?? (disabledHosts.has(hostId) ? false : primed?.autoConnect)
}

export function createHostClientSelectors(
  entries: ReadonlyMap<string, HostClientStoreEntry>,
  pendingOpens: HostClientOpenRegistry,
  userDisconnected?: ReadonlySet<string>,
  primedHosts?: ReadonlyMap<string, HostProfile>,
  disabledAutoConnectHosts?: ReadonlySet<string>
) {
  const getKnownState = (hostId: string): ConnectionState | null => {
    if (userDisconnected?.has(hostId)) {
      return 'disconnected'
    }
    const entry = entries.get(hostId)
    if (entry) {
      return entry.state
    }
    // Why: the Keychain pass predates the store entry; this window is connecting.
    if (pendingOpens.getActivePromise(hostId)) {
      return 'connecting'
    }
    return disabledAutoConnectHosts?.has(hostId) || primedHosts?.get(hostId)?.autoConnect === false
      ? 'disconnected'
      : null
  }
  return {
    getKnownState,
    getState: (hostId: string): ConnectionState => getKnownState(hostId) ?? 'disconnected',
    getClientId: (hostId: string): string | null => entries.get(hostId)?.clientId ?? null,
    getReconnectAttempt: (hostId: string): number =>
      entries.get(hostId)?.client.getReconnectAttempt() ?? 0,
    getLastConnectedAt: (hostId: string): number | null =>
      entries.get(hostId)?.client.getLastConnectedAt() ?? null,
    getActivePath: (hostId: string): MobileConnectionPath =>
      clientActivePath(entries.get(hostId)?.client),
    getPendingPath: (hostId: string): MobileConnectionPath | null =>
      clientPendingPath(entries.get(hostId)?.client),
    isPairingRejected: (hostId: string): boolean =>
      clientPairingRejected(entries.get(hostId)?.client),
    getRelayHostReachability: (hostId: string): RelayHostReachability =>
      clientRelayHostReachability(entries.get(hostId)?.client)
  }
}

export function clientRelayHostReachability(client: RpcClient | undefined): RelayHostReachability {
  const logical = client as Partial<StableLogicalRpcClient> | undefined
  return logical?.getRelayHostReachability?.() ?? 'connecting'
}

export function clientPairingRejected(client: RpcClient | undefined): boolean {
  const logical = client as Partial<StableLogicalRpcClient> | undefined
  return logical?.isPairingRejected?.() ?? false
}

export function clientActivePath(client: RpcClient | undefined): MobileConnectionPath {
  const logical = client as Partial<StableLogicalRpcClient> | undefined
  if (typeof logical?.getActivePath !== 'function') {
    return 'lan'
  }
  // Why: during migration the pending path is what the user is waiting on.
  return logical.getPendingPath?.() ?? logical.getActivePath()
}

export function clientPendingPath(client: RpcClient | undefined): MobileConnectionPath | null {
  const logical = client as Partial<StableLogicalRpcClient> | undefined
  return logical?.getPendingPath?.() ?? null
}
