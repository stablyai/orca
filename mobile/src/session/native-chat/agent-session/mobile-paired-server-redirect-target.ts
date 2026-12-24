import { withTimeout } from '../../../../../src/shared/concurrency/promise-timeout-fallback'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import {
  connectionHostStatus,
  decodeHostStatusReply,
  sendHostStatusRead
} from '../../../query/host-status-query'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from '../../../worktree/execution-hosts/relay-hosts-feed'
import { serverRouteRpcClient } from '../../../worktree/execution-hosts/server-route-rpc-client'
import type {
  MobilePairedRedirectContext,
  MobilePairedRedirectHop,
  MobilePairedRedirectTarget
} from './mobile-paired-server-redirect'

type RedirectBudget = { current: () => boolean; deadline: number }
const FINGERPRINT_PROBE_TIMEOUT_MS = 3_000
const isLocalExecutionHost = (executionHost: ExecutionHostId | undefined): boolean =>
  !executionHost || executionHost === LOCAL_EXECUTION_HOST_ID

async function readClientPeerFingerprint(
  client: RpcClient,
  timeoutMs: number
): Promise<string | undefined> {
  const cached = connectionHostStatus(client)?.status.peerFingerprint
  if (cached) {
    return cached
  }
  if (timeoutMs <= 0 || client.getState() !== 'connected') {
    return undefined
  }
  try {
    const cap = Math.min(FINGERPRINT_PROBE_TIMEOUT_MS, timeoutMs)
    const reply = await withTimeout(
      sendHostStatusRead(client, { timeoutMs: cap, failWhenDisconnected: true }),
      cap,
      undefined
    )
    return reply ? decodeHostStatusReply(reply)?.status?.peerFingerprint : undefined
  } catch {
    return undefined
  }
}

async function matchDirectClientByFingerprint(
  candidates: readonly { hostId: string; client: RpcClient }[],
  peerFingerprint: string,
  deadline: number
): Promise<MobilePairedRedirectTarget | null> {
  const uncached: { hostId: string; client: RpcClient }[] = []
  for (const entry of candidates) {
    const cached = connectionHostStatus(entry.client)?.status.peerFingerprint
    if (cached === peerFingerprint) {
      return { hostId: entry.hostId, client: entry.client }
    }
    if (!cached) {
      uncached.push(entry)
    }
  }
  if (uncached.length === 0) {
    return null
  }
  const remaining = deadline - Date.now()
  const probes = await Promise.all(
    uncached.map(async (entry) => ({
      entry,
      fingerprint: await readClientPeerFingerprint(entry.client, remaining)
    }))
  )
  const matched = probes.find((probe) => probe.fingerprint === peerFingerprint)
  return matched ? { hostId: matched.entry.hostId, client: matched.entry.client } : null
}

function readRelayInventory(client: RpcClient, budget: RedirectBudget) {
  const remaining = budget.deadline - Date.now()
  if (!budget.current() || remaining <= 0 || client.getState() !== 'connected') {
    return Promise.resolve(null)
  }
  return withTimeout(
    relayHostsFeed(client)
      .readAll()
      .catch(() => null),
    remaining,
    null
  )
}

async function matchRelayedServerByFingerprint(
  directClients: readonly { hostId: string; client: RpcClient }[],
  origin: { hostId: string; executionHost?: ExecutionHostId },
  peerFingerprint: string,
  budget: RedirectBudget
): Promise<MobilePairedRedirectTarget | null> {
  for (const direct of directClients) {
    if (!budget.current() || Date.now() >= budget.deadline) {
      return null
    }
    if (direct.client.getState() !== 'connected') {
      continue
    }
    const hosts = await readRelayInventory(direct.client, budget)
    if (!budget.current()) {
      return null
    }
    const candidates = hosts?.filter(
      (host) =>
        host.relay === 'ready' &&
        !(direct.hostId === origin.hostId && host.hostId === origin.executionHost)
    )
    if (!candidates?.length) {
      continue
    }
    const remaining = budget.deadline - Date.now()
    const probes = await Promise.all(
      candidates.map(async (host) => {
        const routed = serverRouteRpcClient(direct.client, host.hostId)
        return { host, routed, fingerprint: await readClientPeerFingerprint(routed, remaining) }
      })
    )
    const matched = probes.find((probe) => probe.fingerprint === peerFingerprint)
    if (matched) {
      return { hostId: direct.hostId, executionHost: matched.host.hostId, client: matched.routed }
    }
  }
  return null
}

async function namedRelay(
  direct: { hostId: string; client: RpcClient },
  executionHost: ExecutionHostId,
  budget: RedirectBudget,
  requireInventory: boolean
): Promise<MobilePairedRedirectTarget | null> {
  if (!budget.current() || Date.now() >= budget.deadline) {
    return null
  }
  const routed = serverRouteRpcClient(direct.client, executionHost)
  if (
    requireInventory ||
    relayHostsFeed(direct.client).getLastReadSnapshot() === null ||
    routed.getState() !== 'connected'
  ) {
    const inventory = await readRelayInventory(direct.client, budget)
    if (!inventory?.some((host) => host.hostId === executionHost && host.relay === 'ready')) {
      return null
    }
  }
  return budget.current() && routed.getState() === 'connected'
    ? { hostId: direct.hostId, executionHost, client: routed }
    : null
}

/** Resolves a paired-server redirect hop to a reachable mobile RpcClient and its route coordinates. */
export async function resolveMobilePairedRedirectTarget(
  origin: { client: RpcClient } & MobilePairedRedirectContext,
  hop: MobilePairedRedirectHop,
  options: RedirectBudget
): Promise<MobilePairedRedirectTarget | null> {
  if (!options.current() || Date.now() >= options.deadline) {
    return null
  }
  const originLocal = isLocalExecutionHost(origin.executionHost)
  const orderedDirect = [...origin.getAllClients()]
    .filter((entry) => entry.client.getState() === 'connected')
    .sort((a, b) => Number(b.hostId === origin.hostId) - Number(a.hostId === origin.hostId))

  if (hop.peerFingerprint) {
    const directCandidates = orderedDirect.filter(
      (entry) => !(entry.hostId === origin.hostId && originLocal)
    )
    const directMatch = await matchDirectClientByFingerprint(
      directCandidates,
      hop.peerFingerprint,
      options.deadline
    )
    if (!options.current()) {
      return null
    }
    if (directMatch) {
      return directMatch
    }
    if (originLocal && hop.pairedServer) {
      const local = await namedRelay(
        origin,
        toRuntimeExecutionHostId(hop.pairedServer),
        options,
        false
      )
      if (local) {
        return local
      }
    }
    return matchRelayedServerByFingerprint(orderedDirect, origin, hop.peerFingerprint, options)
  }

  if (originLocal && hop.pairedServer) {
    const executionHost = toRuntimeExecutionHostId(hop.pairedServer)
    const local = await namedRelay(origin, executionHost, options, false)
    if (local) {
      return local
    }
    for (const direct of orderedDirect) {
      if (direct.hostId !== origin.hostId) {
        const matched = await namedRelay(direct, executionHost, options, true)
        if (matched) {
          return matched
        }
      }
    }
    return null
  }
  if (!originLocal) {
    const directOrigin = orderedDirect.find((entry) => entry.hostId === origin.hostId)
    if (directOrigin) {
      return { hostId: directOrigin.hostId, client: directOrigin.client }
    }
  }
  return null
}
