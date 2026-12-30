import type { RuntimeOrchestrationPart } from '../../../../../orchestration/runtime-orchestration-part'
import { remoteServerName } from '../../../../../orchestration/federation/remote-owned/remote-owned-reads'
import {
  retryRemoteHostMismatchError,
  retryWorkspaceGoneError
} from './worker-start-selector-refusal'

export async function inheritRemoteRetryWorktree(
  runtime: {
    parts: { orchestration: Pick<RuntimeOrchestrationPart, 'resolveOrchestrationWorkerServer'> }
  },
  retryOf: string,
  on: string | undefined,
  prior: {
    environmentId: string
    worktreeId: string | null
    recordedName?: string | null
    peerResolvesMissing?: boolean
  }
): Promise<{ worktree?: string; inheritedWorktree?: true }> {
  if (!on) {
    const serverName = await remoteServerName(runtime, prior.environmentId, prior.recordedName)
    throw retryRemoteHostMismatchError(retryOf, serverName)
  }
  const targetServer = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(on)
  if (targetServer.environmentId !== prior.environmentId) {
    return {}
  }
  if (!prior.worktreeId) {
    if (prior.peerResolvesMissing) {
      return {}
    }
    throw retryWorkspaceGoneError(retryOf)
  }
  return { worktree: `id:${prior.worktreeId}`, inheritedWorktree: true }
}
