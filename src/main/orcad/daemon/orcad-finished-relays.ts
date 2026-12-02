import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'
import { keptProviderRelayUnread } from '../../provider-relay/provider-relay-launch-inventory'
import { listRelaysByStart, type RelayStartListing } from './orcad-relay-client-listings'

export {
  listRelaysByStart,
  wrapDaemonRelayListClient,
  type RelayListClient,
  type RelayStartListing
} from './orcad-relay-client-listings'

const CLOSE_CONCURRENCY = 8

export type RelayCensusGeneration = {
  protocolVersion: number
  daemonInstance?: string | null
  providerRelay?: boolean
  liveRelays: number
}

export type CloseFinishedRelaysResult = {
  closed: number
  unproven: number
  skipped: boolean
  outstandingCount?: number | null
}

/** PR 8 close proof: older daemons returning `{}` or `{ closed: false }` never count as reclaimed. */
export const isExplicitRelayCloseProof = (result: unknown): boolean =>
  typeof result === 'object' && result !== null && 'closed' in result && result.closed === true

/**
 * Only an exited, detached, drained relay with same-start stream-end proof, proven tree exit,
 * zero pending requests and zero unread output is finished; everything else stays busy.
 */
export const isRelayOutstanding = (
  info: ProviderRelayInfo,
  options: { reportsOutputEnded?: boolean; sameStart?: boolean } = {}
): boolean =>
  options.sameStart === false ||
  options.reportsOutputEnded === false ||
  info.exit === null ||
  info.attached ||
  info.treeCloseUnproven === true ||
  info.outputEnded !== true ||
  info.pendingCount > 0 ||
  keptProviderRelayUnread(info)

export function reconcileOutstandingRelaysByProtocol(
  generations: readonly RelayCensusGeneration[],
  starts: readonly RelayStartListing[] | null
): Map<number, number> | null {
  if (!starts) {
    return null
  }
  const byProtoStarts = new Map<number, RelayStartListing[]>()
  for (const start of starts) {
    const bucket = byProtoStarts.get(start.protocolVersion) ?? []
    bucket.push(start)
    byProtoStarts.set(start.protocolVersion, bucket)
  }
  const byProtocol = new Map<number, number>()
  const addCount = (protocol: number, count: number): void => {
    if (count > 0) {
      byProtocol.set(protocol, (byProtocol.get(protocol) ?? 0) + count)
    }
  }
  for (const gen of generations) {
    const matched = byProtoStarts.get(gen.protocolVersion)
    if (
      matched &&
      gen.daemonInstance &&
      gen.providerRelay !== false &&
      matched.some(
        (s) => !s.newer && s.daemonInstance !== null && s.daemonInstance !== gen.daemonInstance
      )
    ) {
      return null
    }
    if (
      !matched ||
      matched.length === 0 ||
      (gen.liveRelays > 0 &&
        matched.every((s) => !s.newer && !s.reportsOutputEnded && s.relays.length === 0))
    ) {
      addCount(gen.protocolVersion, gen.liveRelays)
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
  for (const gen of generations) {
    const prev = totals.get(gen.protocolVersion) ?? { relays: 0, allHostRelays: true }
    totals.set(gen.protocolVersion, {
      relays: prev.relays + gen.liveRelays,
      allHostRelays: prev.allHostRelays && gen.providerRelay !== false
    })
  }
  return new Set(
    [...totals.entries()].filter(([, s]) => s.relays === 0 && s.allHostRelays).map(([p]) => p)
  )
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

/** Reclaims finished exited records with same-start stream-end + PR 8 close proof; stops admitting on abort. */
export async function closeFinishedRelays(
  generations: readonly RelayCensusGeneration[] = [],
  listStarts: (signal?: AbortSignal) => Promise<RelayStartListing[] | null> = (abortSignal) =>
    listRelaysByStart({
      knownZeroRelayProtocols: zeroRelayProtocols(generations),
      signal: abortSignal
    }),
  signal?: AbortSignal
): Promise<CloseFinishedRelaysResult> {
  if (signal?.aborted) {
    return { closed: 0, unproven: 0, skipped: true, outstandingCount: null }
  }
  const starts = await listStarts(signal).catch(() => null)
  if (signal?.aborted || !starts) {
    return { closed: 0, unproven: 0, skipped: true, outstandingCount: null }
  }
  const outstanding = reconcileOutstandingRelaysByProtocol(generations, starts)
  if (signal?.aborted || !outstanding) {
    return { closed: 0, unproven: 0, skipped: true, outstandingCount: null }
  }
  const outstandingCount = totalRelays(outstanding)
  if (outstandingCount > 0) {
    return { closed: 0, unproven: 0, skipped: true, outstandingCount }
  }
  const finished = starts
    .filter((s) => !s.newer && s.sameStart && s.reportsOutputEnded)
    .flatMap((start) =>
      start.relays
        .filter((info) => !isRelayOutstanding(info, { reportsOutputEnded: true, sameStart: true }))
        .map((info) => ({ start, info }))
    )
  if (finished.length === 0) {
    return { closed: 0, unproven: 0, skipped: false, outstandingCount: 0 }
  }
  let closed = 0
  let unproven = 0
  await mapWithConcurrency(finished, CLOSE_CONCURRENCY, async ({ start, info }) => {
    if (signal?.aborted) {
      return
    }
    const reply = await start.close(info.relayId).catch(() => null)
    if (isExplicitRelayCloseProof(reply)) {
      closed++
    } else {
      unproven++
    }
  })
  return { closed, unproven, skipped: false, outstandingCount: 0 }
}
