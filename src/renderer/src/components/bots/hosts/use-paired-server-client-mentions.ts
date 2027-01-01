// What each connected agent host says about its pairings, read once per host and shared: a paired
// server's chat lists the agents of every host paired to that server, an ask card finds the host
// it waits on, and Settings shows each host's switches.
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { z } from 'zod'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  PairedServerServersResult,
  type PairedServerListItem
} from '#shared/rpc-contract/paired-server-asks-params'
import { botHostTarget } from '@/lib/bot-hosts'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createPairedServerHostStore } from '#shared/bots/hosts/paired-server-host-store'
import { botMentionServer } from './bot-mention-server'
import {
  outboundServersOfHost,
  resolvePairedServerClients,
  verifiedOneWayOutboundServers,
  type PairedServerHostRead
} from './paired-server-host-match'
import { readsPairedServerAsks } from './paired-server-read-hosts'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const HostStatus = z.object({
  hostDescriptor: z.looseObject({ installationId: z.string() }).nullish()
})

const store = createPairedServerHostStore<ExecutionHostId>({
  canRead: readsPairedServerAsks,
  onError: (_hostId, error) => console.error('Failed to read an agent host’s pairings:', error)
})

// Each half is read on its own, so a failing one keeps its last value and never hides the other.
async function readHost(
  hostId: ExecutionHostId,
  kept: PairedServerHostRead | undefined
): Promise<{ read: PairedServerHostRead; complete: boolean }> {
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
  return {
    read: {
      installationId: status.status === 'fulfilled' ? status.value : (kept?.installationId ?? null),
      servers: servers.status === 'fulfilled' ? servers.value : (kept?.servers ?? [])
    },
    complete: servers.status === 'fulfilled'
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

/** Reads `hostId`'s pairings unless a recent read stands; `fresh` re-reads after a change made here. */
export function requestPairedServerHost(hostId: ExecutionHostId, fresh = false): void {
  void store.request(hostId, (kept) => readHost(hostId, kept?.read), { fresh })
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

/** For a chat on a paired server: the other servers that server is paired to outbound, mapped from
 *  this app's host id to that server's own environment id. With `requireVerifiedInbound: true`
 *  (for picker listing and new tokens), omits peers whose inbound pairing read has not settled
 *  as one-way so bidirectional peers keep `@client:` approval holds. */
export function usePairedServerOutboundHosts(
  hostId: ExecutionHostId | null,
  options?: { requireVerifiedInbound?: boolean }
): ReadonlyMap<ExecutionHostId, string> {
  const environmentId = hostId ? botMentionServer(hostId) : null
  const wanted = environmentId !== null
  const live = useLiveBotHostIds(wanted)
  const reads = usePairedServerHosts(wanted)
  const requireVerified = options?.requireVerifiedInbound === true
  return useMemo(() => {
    if (!hostId || !environmentId) {
      return NO_OUTBOUND
    }
    const preferred = live.length > 0 ? new Set(live) : undefined
    const outbound = outboundServersOfHost(
      reads.get(LOCAL_EXECUTION_HOST_ID),
      reads.get(hostId),
      hostId,
      preferred
    )
    if (outbound.size === 0) {
      return NO_OUTBOUND
    }
    if (!requireVerified) {
      return outbound
    }
    let incompleteHosts: Set<ExecutionHostId> | undefined
    for (const desktopHostId of outbound.keys()) {
      if (store.getEntry(desktopHostId)?.complete === false) {
        if (!incompleteHosts) {
          incompleteHosts = new Set()
        }
        incompleteHosts.add(desktopHostId)
      }
    }
    const verified = verifiedOneWayOutboundServers({
      outboundServers: outbound,
      reads,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      serverHostId: hostId,
      incompleteHosts
    })
    return verified.size > 0 ? verified : NO_OUTBOUND
  }, [reads, live, hostId, environmentId, requireVerified])
}
