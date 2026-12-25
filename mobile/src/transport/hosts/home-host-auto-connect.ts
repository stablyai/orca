import type { ConnectionState } from '../connection/connection-state'
import type { RelayHostReachability } from '../relay/relay-host-reachability'
import { RPC_RECONNECT_ATTEMPT_LIMIT } from '../rpc/rpc-client-reconnect-schedule'
import type { HostProfile } from '../../host-catalog/host-profile'

export type HomeAutoConnectLimit = number | null

export const HOME_AUTO_CONNECT_LIMIT = 6
// Cap spillover admissions when many paired hosts are offline while admitting reachable hosts past the active limit.
export const HOME_AUTO_CONNECT_MAX_HOSTS = HOME_AUTO_CONNECT_LIMIT * 2
// Cold direct hosts need 3 attempts for v1 fallback / keychain load; previously-connected ones get 6 (~30s) for restarts.
const DIRECT_COLD_STALL_ATTEMPTS = 3
const DIRECT_RECONNECT_STALL_ATTEMPTS = 6

export type HomeAutoConnectClientSnapshot = {
  hostId: string
  state: ConnectionState
  pairingRejected: boolean
  relayHostReachability: RelayHostReachability
  reconnectAttempts: number
  lastConnectedAt: number | null
}

type OfflineAttemptBaseline = { attempts: number; onlineFailures: number; wasDialing: boolean }

export type HomeAutoConnectStallState = {
  stalledHostIds: ReadonlySet<string>
  offlineBaselines: ReadonlyMap<string, OfflineAttemptBaseline>
}

const EMPTY_STALL_STATE: HomeAutoConnectStallState = {
  stalledHostIds: new Set(),
  offlineBaselines: new Map()
}

export const createHomeAutoConnectStallState = (): HomeAutoConnectStallState => EMPTY_STALL_STATE

const isConnectable = (host: HostProfile): boolean =>
  host.deviceToken.length > 0 && host.publicKeyB64.length > 0

const byRecency = (left: HostProfile, right: HostProfile): number =>
  right.lastConnected - left.lastConnected || left.id.localeCompare(right.id)

const isDialing = (state: ConnectionState): boolean =>
  state === 'connecting' || state === 'handshaking'

function hasHostStalledAutoConnect(
  snapshot: HomeAutoConnectClientSnapshot,
  hasRelay: boolean,
  effectiveAttempts = snapshot.reconnectAttempts
): boolean {
  if (snapshot.state === 'connected' || isDialing(snapshot.state)) {
    return false
  }
  // 'unreachable' means the phone cannot reach the Relay cell, not that the desktop is down.
  if (
    snapshot.state === 'auth-failed' ||
    snapshot.pairingRejected ||
    snapshot.relayHostReachability === 'host-offline' ||
    snapshot.relayHostReachability === 'host-unresponsive' ||
    snapshot.relayHostReachability === 'signed-out' ||
    snapshot.relayHostReachability === 'credential-refused'
  ) {
    return true
  }
  if (hasRelay) {
    return effectiveAttempts >= RPC_RECONNECT_ATTEMPT_LIMIT
  }
  const threshold =
    snapshot.lastConnectedAt === null ? DIRECT_COLD_STALL_ATTEMPTS : DIRECT_RECONNECT_STALL_ATTEMPTS
  return snapshot.state === 'reconnecting' && effectiveAttempts >= threshold
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) {
    return false
  }
  for (const id of left) {
    if (!right.has(id)) {
      return false
    }
  }
  return true
}

export function reconcileHomeStallState(
  previous: HomeAutoConnectStallState,
  clients: readonly HomeAutoConnectClientSnapshot[],
  hosts: readonly HostProfile[],
  limit: HomeAutoConnectLimit = HOME_AUTO_CONNECT_LIMIT,
  deviceConnected = true
): HomeAutoConnectStallState {
  const connectable = hosts.filter(isConnectable)
  if (limit === null || connectable.length <= limit) {
    return previous === EMPTY_STALL_STATE ? previous : EMPTY_STALL_STATE
  }

  const hostsById = new Map(connectable.map((host) => [host.id, host]))
  let nextStalled: Set<string> | null = null
  let nextBaselines: Map<string, OfflineAttemptBaseline> | null = null
  const stalled = () => (nextStalled ??= new Set(previous.stalledHostIds))
  const baselines = () => (nextBaselines ??= new Map(previous.offlineBaselines))

  for (const hostId of previous.stalledHostIds) {
    if (!hostsById.has(hostId)) {
      stalled().delete(hostId)
    }
  }
  if (previous.offlineBaselines.size > 0) {
    const open = new Set(clients.map((client) => client.hostId))
    for (const hostId of previous.offlineBaselines.keys()) {
      if (!hostsById.has(hostId) || !open.has(hostId)) {
        baselines().delete(hostId)
      }
    }
  }

  for (const client of clients) {
    const host = hostsById.get(client.hostId)
    if (!host) {
      continue
    }
    const curStalled = nextStalled ?? previous.stalledHostIds
    const curBaselines = nextBaselines ?? previous.offlineBaselines
    if (client.state === 'connected' || curStalled.has(client.hostId)) {
      if (client.state === 'connected' && curStalled.has(client.hostId)) {
        stalled().delete(client.hostId)
      }
      if (curBaselines.has(client.hostId)) {
        baselines().delete(client.hostId)
      }
      continue
    }

    // Record offline attempts so returning online counts fresh failures instead of spilling over on dial #1.
    if (!deviceConnected) {
      const prev = curBaselines.get(client.hostId)
      if (
        !prev ||
        prev.attempts !== client.reconnectAttempts ||
        prev.onlineFailures !== 0 ||
        prev.wasDialing
      ) {
        baselines().set(client.hostId, {
          attempts: client.reconnectAttempts,
          onlineFailures: 0,
          wasDialing: false
        })
      }
      continue
    }

    let effectiveAttempts = client.reconnectAttempts
    const baseline = curBaselines.get(client.hostId)
    if (baseline) {
      if (isDialing(client.state)) {
        if (!baseline.wasDialing) {
          baselines().set(client.hostId, { ...baseline, wasDialing: true })
        }
        continue
      }
      const reset = client.reconnectAttempts < baseline.attempts
      const rawDelta = reset
        ? client.reconnectAttempts
        : client.reconnectAttempts - baseline.attempts
      const delta = rawDelta > 0 ? rawDelta : baseline.wasDialing ? 1 : 0
      effectiveAttempts = baseline.onlineFailures + delta
      if (reset || delta > 0 || baseline.wasDialing) {
        baselines().set(client.hostId, {
          attempts: client.reconnectAttempts,
          onlineFailures: effectiveAttempts,
          wasDialing: false
        })
      }
    }

    if (hasHostStalledAutoConnect(client, Boolean(host.relay), effectiveAttempts)) {
      stalled().add(client.hostId)
      if (curBaselines.has(client.hostId)) {
        baselines().delete(client.hostId)
      }
    }
  }

  const candidate = nextStalled ?? previous.stalledHostIds
  if (candidate.size > 0) {
    // Drop evicted spillover and unadmitted host IDs so they do not burst-admit later.
    const admitted = new Set(selectHomeAutoConnectHostIds(connectable, limit, candidate))
    for (const hostId of candidate) {
      if (!admitted.has(hostId)) {
        stalled().delete(hostId)
      }
    }
  }

  const finalStalled =
    nextStalled && !sameStringSet(nextStalled, previous.stalledHostIds)
      ? nextStalled
      : previous.stalledHostIds
  const finalBaselines = nextBaselines ?? previous.offlineBaselines
  if (finalStalled === previous.stalledHostIds && finalBaselines === previous.offlineBaselines) {
    return previous
  }
  return { stalledHostIds: finalStalled, offlineBaselines: finalBaselines }
}

export function selectHomeAutoConnectHostIds(
  hosts: readonly HostProfile[],
  limit: HomeAutoConnectLimit = HOME_AUTO_CONNECT_LIMIT,
  stalledHostIds?: ReadonlySet<string>,
  maxHosts?: number
): string[] {
  const ordered = hosts.filter(isConnectable).sort(byRecency)
  if (limit === null) {
    return ordered.map((host) => host.id)
  }
  const activeLimit = Math.max(0, limit)
  const totalLimit = Math.max(
    activeLimit,
    maxHosts ?? Math.max(activeLimit * 2, HOME_AUTO_CONNECT_MAX_HOSTS)
  )
  const selected: string[] = []
  let activeSlots = 0
  for (const host of ordered) {
    if (
      selected.length >= totalLimit ||
      (selected.length >= activeLimit && activeSlots >= activeLimit)
    ) {
      break
    }
    selected.push(host.id)
    if (!stalledHostIds?.has(host.id) && !host.userDisconnected) {
      activeSlots += 1
    }
  }
  return selected
}

export function resolveHomeHostConnectionState(
  hostId: string,
  state: ConnectionState | undefined,
  autoConnectHostIds: readonly string[]
): ConnectionState {
  return state ?? (autoConnectHostIds.includes(hostId) ? 'connecting' : 'disconnected')
}
