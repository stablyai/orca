import { isHostPairingRefused } from '../host-descriptors/direct-pairing-installations'
import type { Translate } from '../i18n/mobile-i18n'
import type { RelayHostReachability } from '../transport/relay/relay-host-reachability'
import type { MobileConnectionPath } from '../transport/connection/stable-logical-rpc-client'
import {
  classifyConnection,
  isConnectionDialing,
  WARNING_ATTEMPTS,
  type ConnectionVerdict
} from '../transport/connection/connection-health'
import type { ConnectionState } from '../transport/connection/connection-state'
import { resolveHomeHostConnectionState } from '../transport/hosts/home-host-auto-connect'

export type HomeHostConnectionProjectionEntry = {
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

type HomeDialState = Pick<
  HomeHostConnectionInputs,
  'autoConnectHostIds' | 'hostStates' | 'hostConnections'
>

// A desktop outside Home's auto-connect slots hasn't failed just because it has no client.
function opensOnTap(id: string, inputs: HomeDialState): boolean {
  const state = inputs.hostStates[id]
  return (
    (state === undefined || state === 'disconnected') &&
    !Object.hasOwn(inputs.hostConnections, id) &&
    !inputs.autoConnectHostIds.includes(id) &&
    !isHostPairingRefused(id)
  )
}

export function homeOnDemandHostIds(
  hosts: readonly { id: string }[],
  inputs: HomeDialState
): string[] {
  return hosts.filter(({ id }) => opensOnTap(id, inputs)).map(({ id }) => id)
}

/** A paired desktop's connection as its Home row shows it. */
export function classifyHomeHostConnection(
  host: { id: string; name: string; endpoint: string },
  inputs: HomeHostConnectionInputs,
  t: Translate,
  nowMs?: number,
  omitAdvice = false
): { state: ConnectionState; verdict: ConnectionVerdict } {
  const state = resolveHomeHostConnectionState(
    host.id,
    inputs.hostStates[host.id],
    inputs.autoConnectHostIds
  )
  const reconnectAttempts = inputs.hostAttempts[host.id] ?? 0
  // A released client can leave a failed attempt behind. Bots still needs to explain how to retry.
  if (
    opensOnTap(host.id, inputs) &&
    (inputs.hostStates[host.id] === undefined || reconnectAttempts < WARNING_ATTEMPTS)
  ) {
    return {
      state,
      verdict: { kind: 'normal', label: t('components.hostCard.tapToConnect', 'Tap to connect') }
    }
  }
  const connection = inputs.hostConnections[host.id]
  const verdict = classifyConnection(
    {
      state,
      reconnectAttempts,
      lastConnectedAt: inputs.hostLastConnected[host.id] ?? null,
      endpoint: host.endpoint,
      pendingPath: connection?.pendingPath ?? null,
      // The phone retains a confirmed refusal after Home releases the client.
      pairingRejected: connection?.pairingRejected ?? isHostPairingRefused(host.id),
      relayHostReachability: connection?.relayHostReachability ?? 'connecting',
      hostName: host.name,
      nowMs,
      omitAdvice
    },
    t
  )
  return { state, verdict }
}

/** Paired desktops that answer nothing until something changes: not connected and not dialing, as
 *  their Home rows say. Includes desktops that connect only when opened. */
export function homeUnreachableHostIds(
  hosts: readonly { id: string; name: string; endpoint: string }[],
  inputs: HomeHostConnectionInputs,
  nowMs: number,
  t: Translate
): string[] {
  return hosts.flatMap((host) => {
    const { state, verdict } = classifyHomeHostConnection(host, inputs, t, nowMs, true)
    return state !== 'connected' && !isConnectionDialing(verdict) ? [host.id] : []
  })
}
