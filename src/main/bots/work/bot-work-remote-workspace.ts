// A paired server's worker workspace, read on that server the way federationShow reaches it: the
// pinned server for the Dispatch, so a re-paired machine is never asked about another's work.
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'
import type { FederatedDispatchRow } from '../../runtime/orchestration/db/orchestration-records'
import { resolvePinnedFederatedServer } from '../../runtime/orchestration/legacy-remote-home/pinned-federated-server'
import type { BotWorkWorker, BotWorkWorkspace } from './bot-work-types'
import { botWorkWorkspaceName } from './bot-work-workspace-show'

export type BotWorkRemoteRuntime = {
  parts: {
    orchestration: Pick<
      RuntimeOrchestrationPart,
      'getOrchestrationDb' | 'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
    >
  }
}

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
    (await runtime.parts.orchestration.callOrchestrationWorkerServer(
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
 *  one batch. */
export async function readRemoteWorkspace(
  runtime: BotWorkRemoteRuntime,
  worker: BotWorkWorker,
  cache?: Map<string, Promise<BotWorkWorkspace | null>>
): Promise<BotWorkWorkspace | null> {
  const federated = worker.worktreeId
    ? runtime.parts.orchestration
        .getOrchestrationDb()
        .federatedDispatches.getFederatedDispatch(worker.dispatchId)
    : undefined
  if (!federated || !worker.worktreeId) {
    return null
  }
  const cacheKey = `${federated.environment_id}\0${federated.peer_fingerprint}\0${worker.worktreeId}`
  const existing = cache?.get(cacheKey)
  if (existing) {
    return existing
  }
  const worktreeId = worker.worktreeId
  const read = (async (): Promise<BotWorkWorkspace | null> => {
    const pinned = await pinnedServerCall(runtime, federated, worktreeId)
    const { worktree } = await pinned.call<{
      worktree: Pick<Worktree, 'displayName' | 'branch' | 'head'>
    }>('worktree.show', { worktree: `id:${pinned.worktreeId}` })
    return {
      name: botWorkWorkspaceName(worktreeId, worktree),
      branch: worktree.branch || null,
      head: worktree.head,
      // The server's row isn't read here: no PR rather than a GitHub call of its own.
      pullRequest: null
    }
  })()
  cache?.set(cacheKey, read)
  return read
}
