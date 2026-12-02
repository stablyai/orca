import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../../daemon/protocol/daemon-provider-relay-protocol'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { getDaemonSocketPath } from '../../daemon/launch/daemon-spawner'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import {
  getDaemonEndpointFacts,
  getProviderRelayHostClients
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import {
  isNewerDaemonRelayClient,
  newerDaemonRelayClientInstance,
  newerDaemonRelayClients
} from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'

const RELAY_LIST_TIMEOUT_MS = 5_000
const LIST_CONCURRENCY = 8

export type RelayStartListing = {
  close: (relayId: string) => Promise<unknown>
  relays: ProviderRelayInfo[]
  protocolVersion: number
  daemonInstance: string | null
  sameStart: boolean
  reportsOutputEnded: boolean
  newer: boolean
}

export type RelayListClient = Pick<
  DaemonClient,
  'protocolVersion' | 'isConnected' | 'getDaemonIdentity' | 'ensureConnectedWithin'
> & {
  list: (timeoutMs: number) => Promise<ProviderRelayListResult>
  close: (relayId: string) => Promise<unknown>
  newer: boolean
  /** Expected daemon incarnation recorded before first connect (for cold newer-daemon clients). */
  expectedInstance?: string | null
}

const wrappedClients = new WeakMap<DaemonClient, RelayListClient>()

/** Memoized per DaemonClient so overlapping listings coalesce on the same wrapper identity. */
export function wrapDaemonRelayListClient(client: DaemonClient): RelayListClient {
  const existing = wrappedClients.get(client)
  if (existing) {
    return existing
  }
  const channel = providerRelayChannel(client)
  const newer = isNewerDaemonRelayClient(client)
  const wrapped: RelayListClient = {
    protocolVersion: client.protocolVersion,
    isConnected: () => client.isConnected(),
    getDaemonIdentity: () => client.getDaemonIdentity(),
    ensureConnectedWithin: (timeoutMs) => client.ensureConnectedWithin(timeoutMs),
    list: (timeoutMs) => channel.list(timeoutMs),
    close: (relayId) => channel.close(relayId),
    newer,
    expectedInstance: newer ? newerDaemonRelayClientInstance(client) : null
  }
  wrappedClients.set(client, wrapped)
  return wrapped
}

async function hasUnadoptedLazyRelaySocket(clients: readonly DaemonClient[]): Promise<boolean> {
  const runtimeDir =
    process.platform === 'darwin' || process.platform === 'linux'
      ? getDaemonEndpointFacts()?.runtimeDir
      : undefined
  if (
    !runtimeDir ||
    clients.some(
      (c) =>
        c.protocolVersion === PROTOCOL_VERSION &&
        c.isConnected() &&
        c.getDaemonIdentity()?.providerRelay === true
    )
  ) {
    return false
  }
  return access(getDaemonSocketPath(join(runtimeDir, 'relay'))).then(
    () => true,
    () => false
  )
}

async function defaultRelayClients(): Promise<RelayListClient[] | null> {
  const route = providerRelayRoute()
  const base = route
    ? await route.all()
    : getProviderRelayHostClients().filter(
        (c) =>
          isNewerDaemonRelayClient(c) ||
          !c.isConnected() ||
          c.getDaemonIdentity()?.providerRelay === true
      )
  const newer = newerDaemonRelayClients()
  const seen = new Set<DaemonClient>(base)
  const combined = newer.length === 0 ? base : [...base, ...newer.filter((c) => !seen.has(c))]
  return (await hasUnadoptedLazyRelaySocket(combined))
    ? null
    : combined.map(wrapDaemonRelayListClient)
}

const inFlightByClient = new WeakMap<RelayListClient, Promise<RelayStartListing | null>>()

async function listSingleClient(client: RelayListClient): Promise<RelayStartListing | null> {
  const beforeNonce = client.getDaemonIdentity()?.launchNonce ?? client.expectedInstance ?? null
  if (!client.isConnected()) {
    const ok = await client
      .ensureConnectedWithin(RELAY_LIST_TIMEOUT_MS)
      .then(() => true)
      .catch(() => false)
    if (!ok) {
      return null
    }
  }
  const afterConnect = client.getDaemonIdentity()
  if (!afterConnect || (beforeNonce !== null && afterConnect.launchNonce !== beforeNonce)) {
    return null
  }
  if (!afterConnect.providerRelay) {
    return client.newer
      ? {
          close: client.close,
          relays: [],
          protocolVersion: client.protocolVersion,
          daemonInstance: afterConnect.launchNonce,
          sameStart: true,
          reportsOutputEnded: true,
          newer: true
        }
      : null
  }
  const listed = await client.list(RELAY_LIST_TIMEOUT_MS).catch(() => null)
  const afterList = listed ? client.getDaemonIdentity() : null
  if (
    !listed ||
    !afterList?.providerRelay ||
    afterConnect.launchNonce !== afterList.launchNonce ||
    (listed.daemonInstance !== undefined && listed.daemonInstance !== afterList.launchNonce)
  ) {
    return null
  }
  return {
    close: client.close,
    relays: listed.relays,
    protocolVersion: client.protocolVersion,
    daemonInstance: listed.daemonInstance ?? afterList.launchNonce ?? null,
    sameStart: Boolean(afterList.launchNonce && listed.daemonInstance === afterList.launchNonce),
    reportsOutputEnded: listed.reportsOutputEnded === true,
    newer: client.newer
  }
}

export async function listRelaysByStart(
  ports: {
    getClients?: () => Promise<RelayListClient[] | null>
    knownZeroRelayProtocols?: ReadonlySet<number>
    connectUnconnectedNewer?: boolean
  } = {}
): Promise<RelayStartListing[] | null> {
  const clients = await (ports.getClients ?? defaultRelayClients)().catch(() => null)
  if (!clients) {
    return null
  }
  const connectUnconnectedNewer = ports.connectUnconnectedNewer ?? true
  const targets = clients.filter(
    (c) => c.newer || !ports.knownZeroRelayProtocols?.has(c.protocolVersion)
  )
  if (targets.length === 0) {
    return []
  }
  const listings = await mapWithConcurrency(targets, LIST_CONCURRENCY, (client) => {
    if (client.newer && !client.isConnected() && !connectUnconnectedNewer) {
      return Promise.resolve(null)
    }
    const existing = inFlightByClient.get(client)
    if (existing) {
      return existing
    }
    const pending = listSingleClient(client).finally(() => {
      if (inFlightByClient.get(client) === pending) {
        inFlightByClient.delete(client)
      }
    })
    inFlightByClient.set(client, pending)
    return pending
  })
  return listings.every((l): l is RelayStartListing => l !== null) ? listings : null
}
