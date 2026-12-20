// What each connected agent host says about its pairings, read once per host and shared: a paired
// server's chat lists the agents of every host paired to that server, an ask card finds the host
// it waits on, and Settings shows each host's switches.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { z } from 'zod'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  PairedServerServersResult,
  type PairedServerListItem
} from '../../../../shared/rpc-contract/paired-server-asks-params'
import { botHostTarget } from '@/lib/bot-hosts'
import { readLiveBotHostIds, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { botMentionServer } from './bot-mention-server'
import {
  hostsPairedToServer,
  outboundServersOfHost,
  pairedServerKeyOf,
  type PairedServerHostRead
} from './paired-server-host-match'
import { readsPairedServerAsks } from './paired-server-read-hosts'

const HostStatus = z.object({
  hostDescriptor: z.looseObject({ installationId: z.string() }).nullish()
})

// Pairings change rarely; a read older than this is redone when next wanted.
const STALE_MS = 60_000

type Entry = { read: PairedServerHostRead; at: number }

const entries = new Map<ExecutionHostId, Entry>()
const reading = new Set<ExecutionHostId>()
const readAgain = new Set<ExecutionHostId>()
const listeners = new Set<() => void>()
let snapshot: ReadonlyMap<ExecutionHostId, PairedServerHostRead> = new Map()

// Each half is read on its own, so a failing one keeps its last value and never hides the other.
async function readHost(
  hostId: ExecutionHostId,
  kept: PairedServerHostRead | undefined
): Promise<PairedServerHostRead> {
  const target = botHostTarget(hostId)
  const [status, servers] = await Promise.allSettled([
    callRuntimeRpc(target, 'status.get', {}).then(
      (result) => HostStatus.safeParse(result).data?.hostDescriptor?.installationId ?? null
    ),
    callRuntimeRpc(target, 'pairedServerAsks.servers', {}).then(
      (result) => PairedServerServersResult.parse(result).servers,
      (error: unknown) => {
        // An older host keeps no switch, so it lists no servers.
        if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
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
    installationId: status.status === 'fulfilled' ? status.value : (kept?.installationId ?? null),
    servers: servers.status === 'fulfilled' ? servers.value : (kept?.servers ?? [])
  }
}

function publish(): void {
  snapshot = new Map([...entries].map(([id, kept]) => [id, kept.read]))
  listeners.forEach((listener) => listener())
}

/** Shows a server's switch as just set on `hostId` until the host's next read answers, or as it
 *  was when the host refused the change. */
export function showPairedServerAccess(
  hostId: ExecutionHostId,
  environmentId: string,
  access: PairedServerListItem['access']
): void {
  const entry = entries.get(hostId)
  if (!entry) {
    return
  }
  const servers = entry.read.servers.map((server) =>
    server.environmentId === environmentId ? { ...server, access } : server
  )
  entries.set(hostId, { ...entry, read: { ...entry.read, servers } })
  publish()
}

/** Reads `hostId`'s pairings unless a recent read stands; `fresh` re-reads after a change made here. */
export function requestPairedServerHost(hostId: ExecutionHostId, fresh = false): void {
  if (!readsPairedServerAsks(hostId)) {
    return
  }
  if (reading.has(hostId)) {
    if (fresh) {
      readAgain.add(hostId)
    }
    return
  }
  const entry = entries.get(hostId)
  if (!fresh && entry && Date.now() - entry.at < STALE_MS) {
    return
  }
  reading.add(hostId)
  readHost(hostId, entry?.read)
    .then((read) => {
      entries.set(hostId, { read, at: Date.now() })
      publish()
    })
    .catch((error: unknown) => {
      console.error('Failed to read an agent host’s pairings:', error)
    })
    .finally(() => {
      reading.delete(hostId)
      if (readAgain.delete(hostId)) {
        requestPairedServerHost(hostId, true)
      }
    })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const readSnapshot = (): ReadonlyMap<ExecutionHostId, PairedServerHostRead> => snapshot
const NO_HOSTS: readonly ExecutionHostId[] = []
const NO_READS: ReadonlyMap<ExecutionHostId, PairedServerHostRead> = new Map()
const readNoHosts = (): readonly ExecutionHostId[] => NO_HOSTS
const subscribeToNothing = (): (() => void) => () => {}

/** Each connected agent host's pairings, read when `wanted`; a host not read yet is absent. */
export function usePairedServerHosts(
  wanted: boolean
): ReadonlyMap<ExecutionHostId, PairedServerHostRead> {
  const live = useSyncExternalStore(
    wanted ? subscribeToBotChanges : subscribeToNothing,
    wanted ? readLiveBotHostIds : readNoHosts,
    wanted ? readLiveBotHostIds : readNoHosts
  )
  const reads = useSyncExternalStore(subscribe, readSnapshot, readSnapshot)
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
    const serverKey = pairedServerKeyOf(reads.get(LOCAL_EXECUTION_HOST_ID), environmentId)
    return serverKey ? hostsPairedToServer(reads, serverKey, hostId) : NO_CLIENTS
  }, [reads, hostId, environmentId])
}

const NO_OUTBOUND: ReadonlyMap<ExecutionHostId, string> = new Map()

/** For a chat on a paired server: the other servers that server is paired to outbound, mapped from
 *  this app's host id to that server's own environment id. Empty for a chat on this computer. */
export function usePairedServerOutboundHosts(
  hostId: ExecutionHostId | null
): ReadonlyMap<ExecutionHostId, string> {
  const environmentId = hostId ? botMentionServer(hostId) : null
  const reads = usePairedServerHosts(environmentId !== null)
  return useMemo(() => {
    if (!hostId || !environmentId) {
      return NO_OUTBOUND
    }
    const outbound = outboundServersOfHost(
      reads.get(LOCAL_EXECUTION_HOST_ID),
      reads.get(hostId),
      hostId
    )
    return outbound.size > 0 ? outbound : NO_OUTBOUND
  }, [reads, hostId, environmentId])
}
