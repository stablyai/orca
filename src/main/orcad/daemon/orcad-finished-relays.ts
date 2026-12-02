import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { getProviderRelayHostClients } from '../../daemon/providers/lifecycle/daemon-provider-state'
import {
  isNewerDaemonRelayClient,
  newerDaemonRelayClients
} from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import { keptProviderRelayUnread } from '../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'

const RELAY_LIST_TIMEOUT_MS = 5_000
const LIST_CONCURRENCY = 8
const CLOSE_CONCURRENCY = 8

export type RelayCensusGeneration = {
  protocolVersion: number
  daemonInstance?: string | null
  /** False when this generation's PTY daemon does not host chat relays (e.g. Rust PTY host + lazy Node relay daemon). */
  providerRelay?: boolean
  liveRelays: number
}

export type RelayStartListing = {
  close: (relayId: string) => Promise<unknown>
  relays: ProviderRelayInfo[]
  protocolVersion: number
  daemonInstance: string | null
  sameStart: boolean
  reportsOutputEnded: boolean
  newer: boolean
}

export type CloseFinishedRelaysResult = { closed: number; unproven: number; skipped: boolean }

export type RelayListClient = Pick<
  DaemonClient,
  'protocolVersion' | 'isConnected' | 'getDaemonIdentity' | 'ensureConnectedWithin'
> & {
  list: (timeoutMs: number) => Promise<ProviderRelayListResult>
  close: (relayId: string) => Promise<unknown>
  newer: boolean
}

/** PR 8 close proof: older daemons returning `{}` or `{ closed: false }` never count as reclaimed. */
export function isExplicitRelayCloseProof(result: unknown): boolean {
  return (
    typeof result === 'object' && result !== null && 'closed' in result && result.closed === true
  )
}

/**
 * Only an exited, detached, drained relay with same-start stream-end proof, proven tree exit,
 * zero pending requests and zero unread output is finished; everything else stays busy.
 */
export function isRelayOutstanding(
  info: ProviderRelayInfo,
  options: { reportsOutputEnded?: boolean; sameStart?: boolean } = {}
): boolean {
  if (options.sameStart === false || options.reportsOutputEnded === false) {
    return true
  }
  return (
    info.exit === null ||
    info.attached ||
    info.treeCloseUnproven === true ||
    info.outputEnded !== true ||
    info.pendingCount > 0 ||
    keptProviderRelayUnread(info)
  )
}

function wrapDaemonClient(client: DaemonClient): RelayListClient {
  const channel = providerRelayChannel(client)
  return {
    protocolVersion: client.protocolVersion,
    isConnected: () => client.isConnected(),
    getDaemonIdentity: () => client.getDaemonIdentity(),
    ensureConnectedWithin: (timeoutMs) => client.ensureConnectedWithin(timeoutMs),
    list: (timeoutMs) => channel.list(timeoutMs),
    close: (relayId) => channel.close(relayId),
    newer: isNewerDaemonRelayClient(client)
  }
}

async function defaultRelayClients(): Promise<RelayListClient[]> {
  const route = providerRelayRoute()
  const base = route ? await route.all() : getProviderRelayHostClients()
  const newer = newerDaemonRelayClients()
  if (newer.length === 0) {
    return base.map(wrapDaemonClient)
  }
  const seen = new Set<DaemonClient>(base)
  return [...base, ...newer.filter((client) => !seen.has(client))].map(wrapDaemonClient)
}

const inFlightByClient = new WeakMap<RelayListClient, Promise<RelayStartListing | null>>()

async function listSingleClient(
  client: RelayListClient,
  connectUnconnectedNewer: boolean
): Promise<RelayStartListing | null> {
  const beforeNonce = client.getDaemonIdentity()?.launchNonce ?? null
  if (!client.isConnected()) {
    if (client.newer && !connectUnconnectedNewer) {
      return null
    }
    const ok = await client
      .ensureConnectedWithin(RELAY_LIST_TIMEOUT_MS)
      .then(() => true)
      .catch(() => false)
    if (!ok) {
      return null
    }
  }
  const afterConnect = client.getDaemonIdentity()
  if (!afterConnect) {
    return null
  }
  if (!afterConnect.providerRelay) {
    if (!client.newer) {
      return null
    }
    return {
      close: client.close,
      relays: [],
      protocolVersion: client.protocolVersion,
      daemonInstance: afterConnect.launchNonce,
      sameStart: true,
      reportsOutputEnded: true,
      newer: true
    }
  }
  const listed = await client.list(RELAY_LIST_TIMEOUT_MS).catch(() => null)
  const afterList = listed ? client.getDaemonIdentity() : null
  if (
    !listed ||
    !afterList?.providerRelay ||
    (beforeNonce !== null && afterList.launchNonce !== beforeNonce) ||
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
    getClients?: () => Promise<RelayListClient[]>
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
    (client) => client.newer || !ports.knownZeroRelayProtocols?.has(client.protocolVersion)
  )
  if (targets.length === 0) {
    return []
  }
  const listings = await mapWithConcurrency(targets, LIST_CONCURRENCY, (client) => {
    const existing = inFlightByClient.get(client)
    if (existing) {
      return existing
    }
    const pending = listSingleClient(client, connectUnconnectedNewer).finally(() => {
      if (inFlightByClient.get(client) === pending) {
        inFlightByClient.delete(client)
      }
    })
    inFlightByClient.set(client, pending)
    return pending
  })
  return listings.every((listing): listing is RelayStartListing => listing !== null)
    ? listings
    : null
}

export function reconcileOutstandingRelaysByProtocol(
  generations: readonly RelayCensusGeneration[],
  starts: readonly RelayStartListing[] | null
): Map<number, number> | null {
  if (!starts) {
    return null
  }
  const startsByProtocol = new Map<number, RelayStartListing[]>()
  for (const start of starts) {
    const bucket = startsByProtocol.get(start.protocolVersion) ?? []
    bucket.push(start)
    startsByProtocol.set(start.protocolVersion, bucket)
  }
  const byProtocol = new Map<number, number>()
  const addCount = (protocol: number, count: number): void => {
    if (count > 0) {
      byProtocol.set(protocol, (byProtocol.get(protocol) ?? 0) + count)
    }
  }
  for (const generation of generations) {
    const matched = startsByProtocol.get(generation.protocolVersion)
    if (
      matched &&
      generation.daemonInstance &&
      generation.providerRelay !== false &&
      matched.some(
        (start) =>
          !start.newer &&
          start.daemonInstance !== null &&
          start.daemonInstance !== generation.daemonInstance
      )
    ) {
      return null
    }
    if (!matched || matched.length === 0) {
      addCount(generation.protocolVersion, generation.liveRelays)
    }
  }
  for (const start of starts) {
    const count = start.newer
      ? start.relays.length
      : start.relays.filter((info) => isRelayOutstanding(info, start)).length
    addCount(start.protocolVersion, count)
  }
  return byProtocol
}

function zeroRelayProtocols(
  generations: readonly RelayCensusGeneration[] | undefined
): ReadonlySet<number> | undefined {
  if (!generations) {
    return undefined
  }
  const totals = new Map<number, { relays: number; allHostRelays: boolean }>()
  for (const generation of generations) {
    const prev = totals.get(generation.protocolVersion) ?? { relays: 0, allHostRelays: true }
    totals.set(generation.protocolVersion, {
      relays: prev.relays + generation.liveRelays,
      allHostRelays: prev.allHostRelays && generation.providerRelay !== false
    })
  }
  const zero = new Set<number>()
  for (const [protocolVersion, summary] of totals) {
    if (summary.relays === 0 && summary.allHostRelays) {
      zero.add(protocolVersion)
    }
  }
  return zero
}

export async function outstandingRelaysByProtocol(
  generations: readonly RelayCensusGeneration[] = [],
  options: { connectUnconnectedNewer?: boolean } = {}
): Promise<Map<number, number> | null> {
  const starts = await listRelaysByStart({
    knownZeroRelayProtocols: zeroRelayProtocols(generations),
    connectUnconnectedNewer: options.connectUnconnectedNewer
  })
  return reconcileOutstandingRelaysByProtocol(generations, starts)
}

const totalRelays = (byProtocol: ReadonlyMap<number, number>): number =>
  [...byProtocol.values()].reduce((sum, count) => sum + count, 0)

export async function countOutstandingRelays(
  generations: readonly RelayCensusGeneration[] = [],
  options: { connectUnconnectedNewer?: boolean } = {}
): Promise<number | null> {
  const byProtocol = await outstandingRelaysByProtocol(generations, options)
  return byProtocol ? totalRelays(byProtocol) : null
}

/**
 * Reclaims finished exited records only when a fresh authoritative listing proves zero outstanding
 * relays across every start (never dropping a retained or newer relay). Requires same-start
 * stream-end proof and PR 8 explicit close proof (`closed: true`).
 */
export async function closeFinishedRelays(
  generations: readonly RelayCensusGeneration[] = [],
  listStarts: () => Promise<RelayStartListing[] | null> = () =>
    listRelaysByStart({ knownZeroRelayProtocols: zeroRelayProtocols(generations) })
): Promise<CloseFinishedRelaysResult> {
  const starts = await listStarts().catch(() => null)
  const outstanding = reconcileOutstandingRelaysByProtocol(generations, starts)
  if (!starts || !outstanding || totalRelays(outstanding) > 0) {
    return { closed: 0, unproven: 0, skipped: true }
  }
  const finished = starts
    .filter((start) => !start.newer && start.sameStart && start.reportsOutputEnded)
    .flatMap((start) =>
      start.relays
        .filter((info) => !isRelayOutstanding(info, { reportsOutputEnded: true, sameStart: true }))
        .map((info) => ({ start, info }))
    )
  if (finished.length === 0) {
    return { closed: 0, unproven: 0, skipped: false }
  }
  let closed = 0
  let unproven = 0
  await mapWithConcurrency(finished, CLOSE_CONCURRENCY, async ({ start, info }) => {
    const reply = await start.close(info.relayId).catch(() => null)
    if (isExplicitRelayCloseProof(reply)) {
      closed++
    } else {
      unproven++
    }
  })
  return { closed, unproven, skipped: false }
}
