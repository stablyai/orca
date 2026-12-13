import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { remoteServerName } from '../../../../../orchestration/federation/remote-owned/remote-owned-reads'
import {
  retryRemoteHostMismatchError,
  retryWorkspaceGoneError
} from './worker-start-selector-refusal'

export async function inheritRemoteRetryWorktree(
  runtime: Partial<Pick<OrcaRuntimeService, 'resolveOrchestrationWorkerServer'>>,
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
    const serverName = hasServerResolver(runtime)
      ? await remoteServerName(runtime, prior.environmentId, prior.recordedName)
      : (prior.recordedName ?? prior.environmentId)
    throw retryRemoteHostMismatchError(retryOf, serverName)
  }
  const targetServer = await runtime.resolveOrchestrationWorkerServer?.(on)
  if (targetServer?.environmentId !== prior.environmentId) {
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

function hasServerResolver(
  runtime: Partial<Pick<OrcaRuntimeService, 'resolveOrchestrationWorkerServer'>>
): runtime is Pick<OrcaRuntimeService, 'resolveOrchestrationWorkerServer'> {
  return typeof runtime.resolveOrchestrationWorkerServer === 'function'
}
