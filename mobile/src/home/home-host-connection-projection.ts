import { readHostDisplay } from '../host-descriptors/use-host-display'
import { isHostPairingRefused } from '../host-descriptors/direct-pairing-installations'
import type { Translate } from '../i18n/mobile-i18n'
import type { RelayHostReachability } from '../transport/relay/relay-host-reachability'
import type { MobileConnectionPath } from '../transport/connection/stable-logical-rpc-client'
import {
  classifyConnection,
  isConnectionDialing,
  type ConnectionVerdict
} from '../transport/connection/connection-health'
import type { ConnectionState } from '../transport/connection/connection-state'
import { resolveHomeHostConnectionState } from '../transport/hosts/home-host-auto-connect'

type HomeHostConnectionProjectionEntry = {
  hostId: string
  path: MobileConnectionPath
  pendingPath: MobileConnectionPath | null
  pairingRejected: boolean
  relayHostReachability: RelayHostReachability
}

export type HomeHostConnections = Record<string, HomeHostConnectionProjectionEntry>

export function projectHomeHostConnections(
  entries: readonly HomeHostConnectionProjectionEntry[]
): HomeHostConnections {
  // Why: a host named `__proto__` must land as an own key, not mutate the prototype.
  const byHostId: HomeHostConnections = Object.create(null)
  for (const entry of entries) {
    byHostId[entry.hostId] = entry
  }
  Object.setPrototypeOf(byHostId, Object.prototype)
  return byHostId
}

export type HomeHostConnectionInputs = {
  autoConnectHostIds: readonly string[]
  hostAttempts: Readonly<Record<string, number>>
  hostConnections: HomeHostConnections
  hostLastConnected: Readonly<Record<string, number | null>>
  hostStates: Readonly<Record<string, ConnectionState>>
}

/** A paired desktop's connection as its Home row shows it. */
export function classifyHomeHostConnection(
  host: { id: string; name: string; endpoint: string },
  inputs: HomeHostConnectionInputs,
  t: Translate,
  isUserDisconnected: (hostId: string) => boolean,
  nowMs?: number,
  omitAdvice = false
): { state: ConnectionState; verdict: ConnectionVerdict; onDemand?: true } {
  const state = resolveHomeHostConnectionState(
    host.id,
    inputs.hostStates[host.id],
    inputs.autoConnectHostIds
  )
  const connection = inputs.hostConnections[host.id]
  const attempts = inputs.hostAttempts[host.id] ?? 0
  const lastConnectedAt = inputs.hostLastConnected[host.id] ?? null
  // Outside the automatic slots, an untouched computer or a released healthy client hasn't failed.
  if (
    state === 'disconnected' &&
    !Object.hasOwn(inputs.hostConnections, host.id) &&
    !inputs.autoConnectHostIds.includes(host.id) &&
    attempts === 0 &&
    (inputs.hostStates[host.id] === undefined ||
      (lastConnectedAt !== null && !Object.hasOwn(inputs.hostAttempts, host.id))) &&
    !isUserDisconnected(host.id) &&
    !isHostPairingRefused(host.id)
  ) {
    return {
      state,
      verdict: { kind: 'normal', label: t('components.hostCard.tapToConnect', 'Tap to connect') },
      onDemand: true
    }
  }
  const verdict = classifyConnection(
    {
      state,
      reconnectAttempts: attempts,
      lastConnectedAt,
      endpoint: host.endpoint,
      pendingPath: connection?.pendingPath ?? null,
      pairingRejected: connection?.pairingRejected ?? false,
      relayHostReachability: connection?.relayHostReachability ?? 'connecting',
      hostName: host.name,
      nowMs,
      omitAdvice
    },
    t
  )
  return { state, verdict }
}

/** Waiting for a tap also settles Home's reads, but does not warrant a failure message. */
export function homeHostAvailability(
  hosts: readonly { id: string; name: string; endpoint: string }[],
  inputs: HomeHostConnectionInputs,
  nowMs: number,
  t: Translate,
  isUserDisconnected: (hostId: string) => boolean
) {
  const unreachable: string[] = []
  const onDemand = new Map<string, string>()
  for (const host of hosts) {
    const result = classifyHomeHostConnection(host, inputs, t, isUserDisconnected, nowMs, true)
    if (result.state !== 'connected' && !isConnectionDialing(result.verdict)) {
      unreachable.push(host.id)
    }
    if (result.onDemand) {
      onDemand.set(host.id, readHostDisplay(host).title)
    }
  }
  return {
    unreachableKey: unreachable.join('\n'),
    onDemandKey: JSON.stringify([...onDemand]),
    onDemand
  }
}
