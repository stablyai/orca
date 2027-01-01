// What each connected agent host says about its pairings, read once per host and shared: a paired
// server's chat lists the agents of every host paired to that server, an ask card finds the host
// it waits on, and Settings shows each host's switches.
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { z } from 'zod'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  PairedServerServersResult,
  type PairedServerListItem
} from '#shared/rpc-contract/paired-server-asks-params'
import { readLiveBotHostIds } from '@/lib/bot-catalog-snapshot'
import { botHostTarget } from '@/lib/bot-hosts'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createPairedServerHostStore } from '#shared/bots/hosts/paired-server-host-store'
import {
  createUnresolvedProbeRefresher,
  hostsNeedingPairingRefresh,
  type UnresolvedProbeRefresher
} from '#shared/bots/hosts/paired-server-probe-refresh'
import { botMentionServer } from './bot-mention-server'
import {
  outboundServersOfHost,
  resolvePairedServerClients,
  unresolvedOutboundProbeHosts,
  verifiedOneWayOutboundServers,
  type PairedServerHostRead
} from './paired-server-host-match'
import { readsPairedServerAsks } from './paired-server-read-hosts'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const HostStatus = z.object({
  hostDescriptor: z.looseObject({ installationId: z.string() }).nullish()
})

type DesktopHostReadMeta = { serversRead: boolean }

const store = createPairedServerHostStore<ExecutionHostId, DesktopHostReadMeta>({
  canRead: readsPairedServerAsks,
  onError: (_hostId, error) => console.error('Failed to read an agent host’s pairings:', error)
})

// Each half is read on its own, so a failing one keeps its last value and never hides the other.
async function readHost(
  hostId: ExecutionHostId,
  kept: PairedServerHostRead | undefined
): Promise<{ read: PairedServerHostRead; complete: boolean; meta: DesktopHostReadMeta }> {
  const target = botHostTarget(hostId)
  const [status, servers] = await Promise.allSettled([
    callRuntimeRpc(target, 'status.get', {}).then(
      (result) => HostStatus.safeParse(result).data?.hostDescriptor?.installationId ?? null
    ),
    callRuntimeRpc(target, 'pairedServerAsks.servers', {}).then(
      (result) => PairedServerServersResult.parse(result).servers,
      (error: unknown) => {
        // An older host keeps no switch, so it lists no servers.
        if (isMethodMissing(error, HOSTS_BEFORE.v1_4_291)) {
          return []
        }
        throw error
      }
    )
  ])
  if (status.status === 'rejected' && servers.status === 'rejected') {
    throw status.reason
  }
  for (const half of [status, servers]) {
    if (half.status === 'rejected') {
      console.error('Failed to read an agent host’s pairings:', half.reason)
    }
  }
  const serversList = servers.status === 'fulfilled' ? servers.value : (kept?.servers ?? [])
  const serversRead = servers.status === 'fulfilled'
  const hasUnresolvedEntry = serversList.some(
    (entry) =>
      !entry.sharedAgentName &&
      (entry.supported === null ||
        (entry.supported !== false && (entry.serverKey?.trim() ?? '') === ''))
  )
  return {
    read: {
      installationId: status.status === 'fulfilled' ? status.value : (kept?.installationId ?? null),
      servers: serversList
    },
    complete: serversRead && !hasUnresolvedEntry,
    meta: { serversRead }
  }
}

/** Shows a server's switch as just set on `hostId` until the host's next read answers, or as it
 *  was when the host refused the change. */
export function showPairedServerAccess(
  hostId: ExecutionHostId,
  environmentId: string,
  access: PairedServerListItem['access']
): void {
  store.updateServerAccess(hostId, environmentId, access)
}

function requestPairedServerHostAsync(hostId: ExecutionHostId, fresh = false): Promise<void> {
  return store.request(hostId, (kept) => readHost(hostId, kept?.read), { fresh })
}

/** Reads `hostId`'s pairings unless a recent read stands; `fresh` re-reads after a change made here. */
export function requestPairedServerHost(hostId: ExecutionHostId, fresh = false): void {
  void requestPairedServerHostAsync(hostId, fresh)
}

/** Re-reads live hosts with no pairing snapshot yet, an unsettled probe, or a failed `servers` read;
 *  completed snapshots are skipped with zero RPCs. */
export function refreshUnresolvedPairedServerHosts(): void {
  for (const hostId of hostsNeedingPairingRefresh(readLiveBotHostIds(), store.getEntry)) {
    requestPairedServerHost(hostId)
  }
}

const NO_READS: ReadonlyMap<ExecutionHostId, PairedServerHostRead> = new Map()
const readNoPairings = () => NO_READS
/** Each connected agent host's pairings, read when `wanted`; a host not read yet is absent. */
export function usePairedServerHosts(
  wanted: boolean
): ReadonlyMap<ExecutionHostId, PairedServerHostRead> {
  const live = useLiveBotHostIds(wanted)
  const read = wanted ? store.getSnapshot : readNoPairings
  const reads = useSyncExternalStore(wanted ? store.subscribe : subscribeToNothing, read, read)
  useEffect(() => {
    live.forEach((hostId) => requestPairedServerHost(hostId))
  }, [live])
  return useMemo(() => {
    if (!wanted) {
      return NO_READS
    }
    const shown = new Map<ExecutionHostId, PairedServerHostRead>()
    for (const hostId of live) {
      const read = reads.get(hostId)
      if (read) {
        shown.set(hostId, read)
      }
    }
    return shown
  }, [wanted, live, reads])
}

/** This computer's installation id once read; null until then. */
export function useOwnInstallation(): string | null {
  return usePairedServerHosts(true).get(LOCAL_EXECUTION_HOST_ID)?.installationId ?? null
}

const NO_CLIENTS: ReadonlyMap<ExecutionHostId, string> = new Map()

/** For a chat on a paired server: the other agent hosts paired to that server, each with the
 *  installation id its agents are named by there. Empty for a chat on this computer. */
export function usePairedServerClientHosts(
  hostId: ExecutionHostId | null
): ReadonlyMap<ExecutionHostId, string> {
  const environmentId = hostId ? botMentionServer(hostId) : null
  const reads = usePairedServerHosts(environmentId !== null)
  return useMemo(() => {
    if (!hostId || !environmentId) {
      return NO_CLIENTS
    }
    // This app reaches the chat's server under its own pairing, which names the server's host key.
    return resolvePairedServerClients({
      reads,
      serverHostId: hostId,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      environmentId
    })
  }, [reads, hostId, environmentId])
}

const NO_OUTBOUND: ReadonlyMap<ExecutionHostId, string> = new Map()
const NO_UNRESOLVED_HOSTS: readonly ExecutionHostId[] = []

function collectIncompleteHosts(
  localHostId: ExecutionHostId,
  serverHostId: ExecutionHostId,
  outbound: ReadonlyMap<ExecutionHostId, string>
): ReadonlySet<ExecutionHostId> | undefined {
  let incomplete: Set<ExecutionHostId> | undefined
  const markIfIncomplete = (target: ExecutionHostId): void => {
    if (store.getEntry(target)?.meta?.serversRead === false) {
      if (!incomplete) {
        incomplete = new Set()
      }
      incomplete.add(target)
    }
  }
  markIfIncomplete(localHostId)
  markIfIncomplete(serverHostId)
  for (const desktopHostId of outbound.keys()) {
    markIfIncomplete(desktopHostId)
  }
  return incomplete
}

/** Outbound servers paired from `hostId`, mapped from Desktop's host id to `hostId`'s environment id.
 *  With `requireVerifiedInbound: true`, withholds unverified peers to preserve `@client:` approval holds. */
export function usePairedServerOutboundHosts(
  hostId: ExecutionHostId | null,
  options?: { requireVerifiedInbound?: boolean }
): ReadonlyMap<ExecutionHostId, string> {
  const environmentId = hostId ? botMentionServer(hostId) : null
  const wanted = environmentId !== null
  const live = useLiveBotHostIds(wanted)
  const reads = usePairedServerHosts(wanted)
  const requireVerified = options?.requireVerifiedInbound === true
  const { outbound, unresolvedHosts } = useMemo(() => {
    if (!hostId || !environmentId) {
      return { outbound: NO_OUTBOUND, unresolvedHosts: NO_UNRESOLVED_HOSTS }
    }
    const preferred = live.length > 0 ? new Set(live) : undefined
    const full = outboundServersOfHost(
      reads.get(LOCAL_EXECUTION_HOST_ID),
      reads.get(hostId),
      hostId,
      preferred
    )
    if (!requireVerified) {
      return {
        outbound: full.size > 0 ? full : NO_OUTBOUND,
        unresolvedHosts: NO_UNRESOLVED_HOSTS
      }
    }
    const readableLive = live.filter(readsPairedServerAsks)
    const liveHosts = readableLive.length > 0 ? new Set(readableLive) : undefined
    const incompleteHosts = collectIncompleteHosts(LOCAL_EXECUTION_HOST_ID, hostId, full)
    const verified =
      full.size > 0
        ? verifiedOneWayOutboundServers({
            outboundServers: full,
            reads,
            localHostId: LOCAL_EXECUTION_HOST_ID,
            serverHostId: hostId,
            incompleteHosts
          })
        : NO_OUTBOUND
    const unresolved = unresolvedOutboundProbeHosts({
      outboundServers: full,
      reads,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      serverHostId: hostId,
      incompleteHosts,
      liveHosts
    })
    return {
      outbound: verified.size > 0 ? verified : NO_OUTBOUND,
      unresolvedHosts: unresolved.length > 0 ? unresolved : NO_UNRESOLVED_HOSTS
    }
  }, [reads, live, hostId, environmentId, requireVerified])

  const refresherRef = useRef<UnresolvedProbeRefresher | null>(null)
  useEffect(() => {
    if (!requireVerified || !wanted) {
      return
    }
    const refresher = createUnresolvedProbeRefresher({
      onRefresh: (hosts) =>
        Promise.all(hosts.map((targetHostId) => requestPairedServerHostAsync(targetHostId))).then(
          () => undefined
        )
    })
    refresherRef.current = refresher
    return () => {
      refresher.dispose()
      if (refresherRef.current === refresher) {
        refresherRef.current = null
      }
    }
  }, [requireVerified, wanted])

  useEffect(() => {
    if (requireVerified && wanted) {
      refresherRef.current?.sync(unresolvedHosts)
    }
  }, [requireVerified, wanted, unresolvedHosts])

  return outbound
}
