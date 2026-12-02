import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import {
  isNewerDaemonRelayClient,
  newerDaemonRelayClients
} from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import { keptProviderRelayUnread } from '../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'

const RELAY_LIST_TIMEOUT_MS = 5_000
/** Closes admitted at once; each also frees its record's files in the daemon. */
const CLOSE_CONCURRENCY = 8

/** Minimal generation inventory needed to reconcile daemon counts with relay listings. */
export type RelayCensusGeneration = {
  protocolVersion: number
  daemonInstance?: string | null
  liveRelays: number
}

export type RelayStartListing = {
  close: (relayId: string) => Promise<unknown>
  relays: ProviderRelayInfo[]
  protocolVersion: number
  /** Daemon start incarnation from hello/list; null when unknown. */
  daemonInstance: string | null
  /** True only when the list reply echoed the same incarnation as the authenticated hello. */
  sameStart: boolean
  /** Its exited relays say when their output has all reached the spool. */
  reportsOutputEnded: boolean
  /** A newer Orca's daemon: its agents may be ones this build can't judge. */
  newer: boolean
}

export type CloseFinishedRelaysResult = {
  closed: number
  unproven: number
  skipped: boolean
}

/** PR 8 close proof: older daemons returning `{}` or `{ closed: false }` never count as reclaimed. */
export function isExplicitRelayCloseProof(result: unknown): boolean {
  return (
    typeof result === 'object' &&
    result !== null &&
    'closed' in result &&
    (result as { closed?: unknown }).closed === true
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

export type RelayListClient = Pick<
  DaemonClient,
  'protocolVersion' | 'isConnected' | 'getDaemonIdentity' | 'ensureConnectedWithin'
> & {
  list?: (timeoutMs: number) => Promise<ProviderRelayListResult>
  close?: (relayId: string) => Promise<unknown>
  newer?: boolean
}

type ListStartsPorts = {
  getClients?: () => Promise<RelayListClient[]>
  knownZeroRelayProtocols?: ReadonlySet<number>
}

async function defaultRelayClients(): Promise<RelayListClient[]> {
  const route = providerRelayRoute()
  const routeClients = route ? await route.all() : []
  const newerClients = newerDaemonRelayClients()
  if (newerClients.length === 0) {
    return routeClients
  }
  const seen = new Set<DaemonClient>(routeClients)
  const combined: DaemonClient[] = [...routeClients]
  for (const client of newerClients) {
    if (!seen.has(client)) {
      seen.add(client)
      combined.push(client)
    }
  }
  return combined
}

/**
 * Lists relays across every reachable daemon start (including newer relay-only daemons).
 * Returns null if any required start fails to connect, fails hello, cannot list, or was replaced.
 */
export async function listRelaysByStart(
  ports: ListStartsPorts = {}
): Promise<RelayStartListing[] | null> {
  const clients = await (ports.getClients ?? defaultRelayClients)().catch(() => null)
  if (!clients) {
    return null
  }
  const targets = clients.filter((client) => {
    const newer = client.newer ?? isNewerDaemonRelayClient(client as DaemonClient)
    return newer || !ports.knownZeroRelayProtocols?.has(client.protocolVersion)
  })
  if (targets.length === 0) {
    return []
  }
  const listings = await Promise.all(
    targets.map(async (client): Promise<RelayStartListing | null> => {
      const newer = client.newer ?? isNewerDaemonRelayClient(client as DaemonClient)
      const beforeNonce = client.getDaemonIdentity()?.launchNonce ?? null
      if (!client.isConnected()) {
        const connected = await client
          .ensureConnectedWithin(RELAY_LIST_TIMEOUT_MS)
          .then(() => true)
          .catch(() => false)
        if (!connected) {
          return null
        }
      }
      const afterConnect = client.getDaemonIdentity()
      if (!afterConnect?.providerRelay) {
        return null
      }
      const listFn =
        client.list ??
        ((timeoutMs: number) => providerRelayChannel(client as DaemonClient).list(timeoutMs))
      const closeFn =
        client.close ??
        ((relayId: string) => providerRelayChannel(client as DaemonClient).close(relayId))
      const listed = await listFn(RELAY_LIST_TIMEOUT_MS).catch(() => null)
      if (!listed) {
        return null
      }
      const afterList = client.getDaemonIdentity()
      if (!afterList?.providerRelay) {
        return null
      }
      // A reconnect to a different daemon incarnation during the listing makes the result unverifiable.
      if (
        (beforeNonce !== null && afterList.launchNonce !== beforeNonce) ||
        afterConnect.launchNonce !== afterList.launchNonce ||
        (listed.daemonInstance !== undefined && listed.daemonInstance !== afterList.launchNonce)
      ) {
        return null
      }
      const sameStart = Boolean(
        afterList.launchNonce && listed.daemonInstance === afterList.launchNonce
      )
      return {
        close: closeFn,
        relays: listed.relays,
        protocolVersion: client.protocolVersion,
        daemonInstance: listed.daemonInstance ?? afterList.launchNonce ?? null,
        sameStart,
        reportsOutputEnded: listed.reportsOutputEnded === true,
        newer
      }
    })
  )
  return listings.every((listing): listing is RelayStartListing => listing !== null)
    ? listings
    : null
}

/**
 * Reconciles daemon generation relay counts with authoritative per-start relay listings.
 * Missing generations with recorded relays stay busy; replaced generations return null (unknown).
 */
export function reconcileOutstandingRelaysByProtocol(
  generations: readonly RelayCensusGeneration[],
  starts: readonly RelayStartListing[] | null
): Map<number, number> | null {
  if (!starts) {
    return null
  }
  const startsByProtocol = new Map<number, RelayStartListing[]>()
  for (const start of starts) {
    const existing = startsByProtocol.get(start.protocolVersion)
    if (existing) {
      existing.push(start)
    } else {
      startsByProtocol.set(start.protocolVersion, [start])
    }
  }
  const byProtocol = new Map<number, number>()
  for (const generation of generations) {
    const matched = startsByProtocol.get(generation.protocolVersion)
    if (matched && generation.daemonInstance) {
      const replaced = matched.some(
        (start) =>
          start.daemonInstance !== null && start.daemonInstance !== generation.daemonInstance
      )
      if (replaced) {
        return null
      }
    }
    if (generation.liveRelays > 0 && (!matched || matched.length === 0)) {
      byProtocol.set(
        generation.protocolVersion,
        (byProtocol.get(generation.protocolVersion) ?? 0) + generation.liveRelays
      )
    }
  }
  for (const start of starts) {
    const count = start.newer
      ? start.relays.length
      : start.relays.filter((info) =>
          isRelayOutstanding(info, {
            reportsOutputEnded: start.reportsOutputEnded,
            sameStart: start.sameStart
          })
        ).length
    if (count > 0) {
      byProtocol.set(start.protocolVersion, (byProtocol.get(start.protocolVersion) ?? 0) + count)
    }
  }
  return byProtocol
}

function zeroRelayProtocols(
  generations: readonly RelayCensusGeneration[] | undefined
): ReadonlySet<number> | undefined {
  if (!generations) {
    return undefined
  }
  const totals = new Map<number, number>()
  for (const generation of generations) {
    totals.set(
      generation.protocolVersion,
      (totals.get(generation.protocolVersion) ?? 0) + generation.liveRelays
    )
  }
  const zero = new Set<number>()
  for (const [protocolVersion, total] of totals) {
    if (total === 0) {
      zero.add(protocolVersion)
    }
  }
  return zero
}

/**
 * Chat agents still running or holding output, by the protocol of the daemon keeping them
 * (including reachable newer relay-only daemons); null if any required start can't say.
 */
export async function outstandingRelaysByProtocol(
  generations: readonly RelayCensusGeneration[] = []
): Promise<Map<number, number> | null> {
  const starts = await listRelaysByStart({
    knownZeroRelayProtocols: zeroRelayProtocols(generations)
  })
  return reconcileOutstandingRelaysByProtocol(generations, starts)
}

const totalRelays = (byProtocol: ReadonlyMap<number, number>): number =>
  [...byProtocol.values()].reduce((sum, count) => sum + count, 0)

/** Chat agents still running or holding output, across every daemon start; null if one can't say. */
export async function countOutstandingRelays(
  generations: readonly RelayCensusGeneration[] = []
): Promise<number | null> {
  const byProtocol = await outstandingRelaysByProtocol(generations)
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
