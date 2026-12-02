import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../../daemon/protocol/daemon-provider-relay-protocol'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../daemon/endpoint/publication/daemon-endpoint-probe'
import { getDaemonSocketPath } from '../../daemon/launch/daemon-spawner'
import { pruneDeadNewerProtocolHolds } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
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
const DAEMON_ARTIFACT_RE = /^daemon-v(\d+)\.(?:sock|pid)$/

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

type CoalescedWaiter = { signal?: AbortSignal }
type InFlightDefaultClients = {
  promise: Promise<RelayListClient[] | null>
  waiters: Set<CoalescedWaiter>
}

const hasAnyLiveWaiter = (waiters: ReadonlySet<CoalescedWaiter>): boolean =>
  [...waiters].some((active) => !active.signal?.aborted)

/** True when `<runtimeDir>/relay` contains any live listening daemon socket whose endpoint is uncovered. */
export async function hasUnadoptedLazyRelaySocket(
  clients: readonly DaemonClient[],
  hasLiveWaiter: () => boolean = () => true
): Promise<boolean> {
  const runtimeDir =
    hasLiveWaiter() && (process.platform === 'darwin' || process.platform === 'linux')
      ? getDaemonEndpointFacts()?.runtimeDir
      : undefined
  if (!runtimeDir) {
    return false
  }
  const relayDir = join(runtimeDir, 'relay')
  const entries = await readdir(relayDir).catch(() => null)
  if (!entries?.length || !hasLiveWaiter()) {
    return false
  }
  const coveredSockets = new Set(
    clients
      .filter((c) => c.isConnected() && c.getDaemonIdentity()?.providerRelay === true)
      .map((c) => c.socketPath)
  )
  const candidateVersions = new Set<number>()
  for (const name of entries) {
    const match = DAEMON_ARTIFACT_RE.exec(name)
    if (match) {
      candidateVersions.add(Number(match[1]))
    }
  }
  const uncoveredPaths = [...candidateVersions]
    .map((version) => getDaemonSocketPath(relayDir, version))
    .filter((socketPath) => !coveredSockets.has(socketPath))
  if (uncoveredPaths.length === 0) {
    return false
  }
  const probes = await mapWithConcurrency(uncoveredPaths, LIST_CONCURRENCY, async (socketPath) =>
    hasLiveWaiter() ? !endpointIsProvenDead(await probeSocketConnect(socketPath)) : false
  )
  return probes.some(Boolean)
}

let inFlightDefaultClients: InFlightDefaultClients | null = null

async function discoverDefaultRelayClients(
  hasLiveWaiter: () => boolean
): Promise<RelayListClient[] | null> {
  if (!hasLiveWaiter()) {
    return null
  }
  await pruneDeadNewerProtocolHolds()
  if (!hasLiveWaiter()) {
    return null
  }
  const route = providerRelayRoute()
  let combined: DaemonClient[]
  if (route) {
    const base = await route.all()
    if (!hasLiveWaiter()) {
      return null
    }
    const newer = newerDaemonRelayClients()
    if (newer.length === 0) {
      combined = base
    } else {
      const seen = new Set<DaemonClient>(base)
      combined = [...base, ...newer.filter((c) => !seen.has(c))]
    }
  } else {
    // getProviderRelayHostClients() already includes newerDaemonRelayClients() once.
    combined = getProviderRelayHostClients().filter(
      (c) =>
        isNewerDaemonRelayClient(c) ||
        !c.isConnected() ||
        c.getDaemonIdentity()?.providerRelay === true
    )
  }
  if (!hasLiveWaiter()) {
    return null
  }
  return (await hasUnadoptedLazyRelaySocket(combined, hasLiveWaiter))
    ? null
    : combined.map(wrapDaemonRelayListClient)
}

function defaultRelayClients(signal?: AbortSignal): Promise<RelayListClient[] | null> {
  const waiter: CoalescedWaiter = { signal }
  if (inFlightDefaultClients) {
    const existing = inFlightDefaultClients
    existing.waiters.add(waiter)
    return existing.promise.finally(() => {
      existing.waiters.delete(waiter)
    })
  }
  const waiters = new Set<CoalescedWaiter>([waiter])
  const entry: InFlightDefaultClients = {
    waiters,
    promise: discoverDefaultRelayClients(() => hasAnyLiveWaiter(waiters)).finally(() => {
      if (inFlightDefaultClients === entry) {
        inFlightDefaultClients = null
      }
    })
  }
  inFlightDefaultClients = entry
  return entry.promise.finally(() => {
    waiters.delete(waiter)
  })
}

type InFlightClientList = {
  promise: Promise<RelayStartListing | null>
  waiters: Set<CoalescedWaiter>
}

const inFlightByClient = new WeakMap<RelayListClient, InFlightClientList>()

async function listSingleClient(
  client: RelayListClient,
  hasLiveWaiter: () => boolean
): Promise<RelayStartListing | null> {
  if (!hasLiveWaiter()) {
    return null
  }
  // Always prefer expectedInstance over a connected identity so retries never accept a replacement.
  const expectedNonce = client.expectedInstance ?? client.getDaemonIdentity()?.launchNonce ?? null
  if (!client.isConnected()) {
    const ok = await client
      .ensureConnectedWithin(RELAY_LIST_TIMEOUT_MS)
      .then(() => true)
      .catch(() => false)
    if (!ok || !hasLiveWaiter()) {
      return null
    }
  }
  const afterConnect = client.getDaemonIdentity()
  if (!afterConnect || (expectedNonce !== null && afterConnect.launchNonce !== expectedNonce)) {
    return null
  }
  if (!afterConnect.providerRelay) {
    // A reachable daemon that explicitly completed hello without relay support hosts no chat relays
    // (reconciliation still keeps generation.liveRelays if the daemon reported any).
    return {
      close: client.close,
      relays: [],
      protocolVersion: client.protocolVersion,
      daemonInstance: afterConnect.launchNonce,
      sameStart: true,
      reportsOutputEnded: false,
      newer: client.newer
    }
  }
  if (!hasLiveWaiter()) {
    return null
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
    signal?: AbortSignal
  } = {}
): Promise<RelayStartListing[] | null> {
  if (ports.signal?.aborted) {
    return null
  }
  const clients = await (
    ports.getClients ? ports.getClients() : defaultRelayClients(ports.signal)
  ).catch(() => null)
  if (!clients || ports.signal?.aborted) {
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
    if (ports.signal?.aborted) {
      return Promise.resolve(null)
    }
    if (client.newer && !client.isConnected() && !connectUnconnectedNewer) {
      return Promise.resolve(null)
    }
    const waiter: CoalescedWaiter = { signal: ports.signal }
    const existing = inFlightByClient.get(client)
    if (existing) {
      existing.waiters.add(waiter)
      return existing.promise.finally(() => {
        existing.waiters.delete(waiter)
      })
    }
    const waiters = new Set<CoalescedWaiter>([waiter])
    const entry: InFlightClientList = {
      waiters,
      promise: listSingleClient(client, () => hasAnyLiveWaiter(waiters)).finally(() => {
        if (inFlightByClient.get(client) === entry) {
          inFlightByClient.delete(client)
        }
      })
    }
    inFlightByClient.set(client, entry)
    return entry.promise.finally(() => {
      waiters.delete(waiter)
    })
  })
  return !ports.signal?.aborted && listings.every((l): l is RelayStartListing => l !== null)
    ? listings
    : null
}
