// What each connected bot host says about its pairings, read once per host and shared: a paired
// server's chat lists the agents of every host paired to that server, an ask card finds the host
// it waits on, and Settings shows each host's switches.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { z } from 'zod'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { PairedServerServersResult } from '../../../../shared/rpc-contract/paired-server-asks-params'
import { botHostTarget } from '@/lib/bot-hosts'
import { readLiveBotHostIds, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { botMentionServer } from './bot-mention-server'
import {
  hostsPairedToServer,
  pairedServerKeyOf,
  type PairedServerHostRead
} from './paired-server-host-match'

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

async function readHost(hostId: ExecutionHostId): Promise<PairedServerHostRead> {
  const target = botHostTarget(hostId)
  const [installationId, servers] = await Promise.all([
    callRuntimeRpc(target, 'status.get', {}).then(
      (status) => HostStatus.safeParse(status).data?.hostDescriptor?.installationId ?? null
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
  return { installationId, servers }
}

/** Reads `hostId`'s pairings unless a recent read stands; `fresh` re-reads after a change made here. */
export function requestPairedServerHost(hostId: ExecutionHostId, fresh = false): void {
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
  readHost(hostId)
    .then((read) => {
      entries.set(hostId, { read, at: Date.now() })
      snapshot = new Map([...entries].map(([id, kept]) => [id, kept.read]))
      listeners.forEach((listener) => listener())
    })
    .catch((error: unknown) => {
      console.error('Failed to read a bot host’s paired servers:', error)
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

/** Each connected bot host's pairings, read when `wanted`; a host not read yet is absent. */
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

const NO_CLIENTS: ReadonlyMap<ExecutionHostId, string> = new Map()

/** For a chat on a paired server: the other bot hosts paired to that server, each with the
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
