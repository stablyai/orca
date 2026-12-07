// A paired server's worker workspace, read on that server the way federationShow reaches it: the
// pinned server for the Dispatch, so a re-paired machine is never asked about another's work.
import type { Worktree } from '../../shared/worktree/types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { FederatedDispatchRow } from '../runtime/orchestration/db/orchestration-records'
import { resolvePinnedFederatedServer } from '../runtime/orchestration/legacy-remote-home/pinned-federated-server'
import type { BotWorkWorker, BotWorkWorkspace } from './bot-work-types'
import {
  ownerServerLinkOf,
  readWorkspaceOnOwningServer,
  type OwnerServerRuntime
} from './bot-work-owner-server-read'

export type BotWorkRemoteRuntime = Pick<
  OrcaRuntimeService,
  'getOrchestrationDb' | 'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
> &
  Partial<Pick<OwnerServerRuntime, 'readMachineName' | 'getRuntimeId' | 'notifyMessageArrived'>>

// Within the turn note's wait, so a slow server only drops the read.
const REMOTE_READ_TIMEOUT_MS = 10_000

type RemoteCall = <T>(method: string, params: unknown) => Promise<T>

/** A call to the worker's pinned server. */
async function pinnedServerCall(
  runtime: BotWorkRemoteRuntime,
  federated: FederatedDispatchRow,
  worktreeId: string
): Promise<{ call: RemoteCall; worktreeId: string }> {
  const server = await resolvePinnedFederatedServer(runtime, federated)
  const call: RemoteCall = async <T>(method: string, params: unknown): Promise<T> =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call names a paired Orca method whose reply is that shape, as federationShow's reader trusts it.
    (await runtime.callOrchestrationWorkerServer(
      server.environmentId,
      method,
      params,
      REMOTE_READ_TIMEOUT_MS,
      undefined,
      { expectedEnvironmentPairingRevision: server.pairingRevision }
    )) as T
  return { call, worktreeId }
}

/** The workspace on its server, or null when the Dispatch, server or workspace can't be read; a
 *  remote read never proves a deletion. `cache` deduplicates identical pinned worktree reads across
 *  one batch; no call starts after `deadline`. */
export async function readRemoteWorkspace(
  runtime: BotWorkRemoteRuntime,
  worker: BotWorkWorker,
  cache?: Map<string, Promise<BotWorkWorkspace | null>>,
  deadline = Number.POSITIVE_INFINITY
): Promise<BotWorkWorkspace | null> {
  const federated = worker.worktreeId
    ? runtime.getOrchestrationDb().getFederatedDispatch(worker.dispatchId)
    : undefined
  if (!worker.worktreeId) {
    return null
  }
  if (!federated) {
    return readServerOwnedWorkspace(runtime, worker, cache, deadline)
  }
  const cacheKey = `${federated.environment_id}\0${federated.peer_fingerprint}\0${worker.worktreeId}`
  const existing = cache?.get(cacheKey)
  if (existing) {
    return existing
  }
  const worktreeId = worker.worktreeId
  const read = (async (): Promise<BotWorkWorkspace | null> => {
    const pinned = await pinnedServerCall(runtime, federated, worktreeId)
    if (Date.now() >= deadline) {
      return null
    }
    const { worktree } = await pinned.call<{
      worktree: Pick<Worktree, 'displayName' | 'branch' | 'head'>
    }>('worktree.show', { worktree: `id:${pinned.worktreeId}` })
    return {
      name: worktree.displayName || worktree.branch,
      branch: worktree.branch || null,
      head: worktree.head,
      // The server's row isn't read here: no PR rather than a GitHub call of its own.
      pullRequest: null
    }
  })()
  cache?.set(cacheKey, read)
  return read
}

/** A worker the server runs as its own (worker-start --on): its workspace and PR read there. */
function readServerOwnedWorkspace(
  runtime: BotWorkRemoteRuntime,
  worker: BotWorkWorker,
  cache?: Map<string, Promise<BotWorkWorkspace | null>>,
  deadline = Number.POSITIVE_INFINITY
): Promise<BotWorkWorkspace | null> {
  const { readMachineName, getRuntimeId, notifyMessageArrived } = runtime
  if (!readMachineName || !getRuntimeId || !notifyMessageArrived) {
    return Promise.resolve(null)
  }
  // Each worker's own Run link: two links can name the same workspace, and a closed one reads nothing.
  const link = ownerServerLinkOf(runtime, worker)
  if (!link) {
    return Promise.resolve(null)
  }
  const cacheKey = `${worker.host}\0owned\0${link.conversation_id}\0${worker.worktreeId}`
  const existing = cache?.get(cacheKey)
  if (existing) {
    return existing
  }
  const read = readWorkspaceOnOwningServer(
    { ...runtime, readMachineName, getRuntimeId, notifyMessageArrived },
    worker,
    link,
    deadline
  )
  cache?.set(cacheKey, read)
  return read
}
