import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import { resolveDispatchCallerWorktreeId } from '../../../rpc/methods/orchestration/orchestration-caller-workspace'
import { projectNameSelector } from '../../hosts/host-repo-selector'
import { OrchestrationError } from '../../orchestration-error'

type StartParams = z.infer<typeof WorkerStartParams>

/**
 * `worker-start --on <host>` without --worktree: the host has no checkout of the caller's
 * workspace, so it makes a new worktree of the caller's project by name, as a move does. A retry
 * and a --terminal start keep their own rules.
 */
export async function withRemoteWorktreeDefault(
  runtime: OrcaRuntimeService,
  params: StartParams,
  caller: RpcContext['orchestrationCaller']
): Promise<StartParams> {
  if (params.worktree || params.retryOf || params.terminal) {
    return params
  }
  const repo = params.repo ?? (await callerProjectSelector(runtime, params.from, caller))
  if (!repo) {
    throw new OrchestrationError(
      'invalid_argument',
      `--on ${params.on ?? '<host>'} starts the worker in a new worktree there, and this caller's workspace names no project. Add --repo <project on that host> (see orca repo list there), or --worktree. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return { ...params, worktree: 'new-top-level', repo }
}

async function callerProjectSelector(
  runtime: OrcaRuntimeService,
  from: string,
  caller: RpcContext['orchestrationCaller']
): Promise<string | null> {
  try {
    const worktreeId = await resolveDispatchCallerWorktreeId(runtime, from, caller)
    const worktree = await runtime.showManagedWorktree(`id:${worktreeId}`)
    return projectNameSelector((await runtime.showRepo(worktree.repoId)).displayName)
  } catch {
    return null
  }
}
