import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { THREAD_RECORDS_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import type { ClosedThread } from '../../../../src/shared/threads/thread-wire'
import type { NO_HOST_LIST_INPUT } from '../../host-screen/catalog/host-list-queries'
import { defineHostQuery } from '../../query/host-query'
import { ReadCrossedReconnectError } from '../../query/host-query-errors'
import {
  decodeHostStatusReply,
  hostConnectionEpoch,
  readHostStatusReply
} from '../../query/host-status-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { noteClosedThreads } from './reopen-thread'
import { noteThreadSnoozes } from './thread-snooze-deadlines'
import { closedThreadsRead } from './thread-operations'

export type ClosedThreads = {
  revision: string | null
  threads: readonly ClosedThread[]
  /** What its host last said it keeps, so a busy one isn't asked again with every change. */
  support?: { epoch: string; at: number; keepsThreads: boolean }
}

// A relayed host can be updated without the phone's connection noticing.
const SUPPORT_HOLDS_MS = 5 * 60_000

// Same pace as the agent rows these are listed with.
const CLOSED_THREADS_FLOOR_MS = 3000

async function keepsThreads(client: RpcClient): Promise<boolean> {
  const status = decodeHostStatusReply(await readHostStatusReply(client))?.status
  if (!status) {
    throw new Error('The host did not say what it keeps.')
  }
  return status.capabilities?.includes(THREAD_RECORDS_RUNTIME_CAPABILITY) ?? false
}

/** One host's threads whose tab is gone; none from a host that keeps no thread records. */
export const closedThreadsQuery = defineHostQuery<typeof NO_HOST_LIST_INPUT, ClosedThreads>({
  family: 'threads.closed',
  fetch: async (client, { exec }, _input, previous, { hostId }) => {
    const relayed = exec === LOCAL_EXECUTION_HOST_ID ? undefined : exec
    const scoped = relayed ? scopeRpcClientToExecutionHost(client, relayed) : client
    const epoch = hostConnectionEpoch(client)
    const known = previous?.support
    const support =
      known?.epoch === epoch && Date.now() - known.at < SUPPORT_HOLDS_MS
        ? known
        : { epoch, at: Date.now(), keepsThreads: await keepsThreads(scoped) }
    if (epoch !== hostConnectionEpoch(client)) {
      throw new ReadCrossedReconnectError()
    }
    if (!support.keepsThreads) {
      return { revision: null, threads: [], support }
    }
    const revision = previous?.revision
    const reply = closedThreadsRead.interpret(
      await closedThreadsRead.request(scoped, revision ? { revision } : {})
    )
    if (epoch !== hostConnectionEpoch(client)) {
      throw new ReadCrossedReconnectError()
    }
    if ('unchanged' in reply) {
      return { revision: reply.revision, threads: previous?.threads ?? [], support }
    }
    noteThreadSnoozes(hostId, relayed, reply.threads)
    noteClosedThreads(hostId, relayed, reply.threads)
    return { ...reply, support }
  },
  staleTime: CLOSED_THREADS_FLOOR_MS,
  gcTime: 30 * 60_000,
  refetchOnWindowFocus: true,
  signal: {
    events: ['agentListChanged', 'relayHostRowsChanged'],
    floorMs: CLOSED_THREADS_FLOOR_MS,
    matches: (event, { exec }) =>
      event.type === 'relayHostRowsChanged'
        ? event.hostId === exec
        : exec === LOCAL_EXECUTION_HOST_ID
  }
})
