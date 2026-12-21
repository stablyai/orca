import type {
  GitForkSyncExpectedUpstream,
  GitForkSyncResult
} from '../../../../../shared/git/remotes/git-fork-sync'
import type { GitUpstreamDivergedProbeMode } from '../../../../../shared/git/remotes/git-upstream-status'
import type {
  GitAbortOperationRequest,
  GitUpstreamStatus,
  RebaseFromBaseResult,
  GitPullResult
} from '../../../../../shared/git/status/git-status-types'
import { GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS } from '../../../../../shared/git/commands/git-write-rpc-timeout'
import { REBASE_FROM_BASE_RPC_TIMEOUT_MS } from '../../../../../shared/git/remotes/git-rebase-source'
import type { GitPushTarget } from '../../../../../shared/worktree/types'
import type { GitCommitOutcome } from '../../../../../shared/host-copy/host-copy'
import { resolveLocalWorktreePath, type RuntimeGitContext } from './runtime-git-client-context'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'

function expectedRunIdentityParams(request: GitAbortOperationRequest) {
  return request.expectedRunIdentity ? { expectedRunIdentity: request.expectedRunIdentity } : {}
}

export async function abortRuntimeGitMerge(
  context: RuntimeGitContext,
  request: GitAbortOperationRequest = {}
): Promise<void> {
  const target = context.target
  const expected = expectedRunIdentityParams(request)
  if (target.kind === 'local' || !context.worktreeId) {
    await window.api.git.abortMerge({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...expected
    })
    return
  }
  // Older servers drop the unknown field and abort as before.
  await callRuntimeRpc(
    target,
    'git.abortMerge',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), ...expected },
    { timeoutMs: 30_000 }
  )
}

export async function abortRuntimeGitRebase(
  context: RuntimeGitContext,
  request: GitAbortOperationRequest = {}
): Promise<void> {
  const target = context.target
  const expected = expectedRunIdentityParams(request)
  if (target.kind === 'local' || !context.worktreeId) {
    await window.api.git.abortRebase({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...expected
    })
    return
  }
  await callRuntimeRpc(
    target,
    'git.abortRebase',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), ...expected },
    { timeoutMs: 30_000 }
  )
}

export async function getRuntimeGitUpstreamStatus(
  context: RuntimeGitContext,
  pushTarget?: GitPushTarget,
  options?: { background?: boolean; divergedProbeMode?: GitUpstreamDivergedProbeMode }
): Promise<GitUpstreamStatus> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.upstreamStatus({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...(pushTarget ? { pushTarget } : {}),
      ...(options?.divergedProbeMode ? { divergedProbeMode: options.divergedProbeMode } : {})
    })
  }
  return callRuntimeRpc<GitUpstreamStatus>(
    target,
    'git.upstreamStatus',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      ...(pushTarget ? { pushTarget } : {}),
      ...(options?.divergedProbeMode ? { divergedProbeMode: options.divergedProbeMode } : {})
    },
    { timeoutMs: 15_000, background: options?.background }
  )
}

export async function fetchRuntimeGit(
  context: RuntimeGitContext,
  pushTarget?: GitPushTarget,
  forSync?: boolean
): Promise<void> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    await window.api.git.fetch({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...(context.worktreeId ? { worktreeId: context.worktreeId } : {}),
      ...(forSync ? { forSync } : {}),
      ...(pushTarget ? { pushTarget } : {})
    })
    return
  }
  await callRuntimeRpc(
    target,
    'git.fetch',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      ...(forSync ? { forSync } : {}),
      ...(pushTarget ? { pushTarget } : {})
    },
    { timeoutMs: 30_000, responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
  )
}

export async function syncRuntimeGitForkDefaultBranch(
  context: RuntimeGitContext,
  expectedUpstream: GitForkSyncExpectedUpstream,
  background = false
): Promise<GitForkSyncResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.syncFork({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      expectedUpstream,
      ...(background ? { background } : {})
    })
  }
  return callRuntimeRpc<GitForkSyncResult>(
    target,
    'git.forkSync',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      expectedUpstream,
      ...(background ? { background } : {})
    },
    { timeoutMs: 60_000 }
  )
}

export async function pullRuntimeGit(
  context: RuntimeGitContext,
  pushTarget?: GitPushTarget,
  afterFetch?: boolean
): Promise<GitPullResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.pull({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...(context.worktreeId ? { worktreeId: context.worktreeId } : {}),
      ...(afterFetch ? { afterFetch } : {}),
      ...(pushTarget ? { pushTarget } : {})
    })
  }
  return callRuntimeRpc<GitPullResult>(
    target,
    'git.pull',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      ...(afterFetch ? { afterFetch } : {}),
      ...(pushTarget ? { pushTarget } : {})
    },
    { timeoutMs: 30_000, responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
  )
}

export async function fastForwardRuntimeGit(
  context: RuntimeGitContext,
  pushTarget?: GitPushTarget
): Promise<GitPullResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.fastForward({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...(context.worktreeId ? { worktreeId: context.worktreeId } : {}),
      ...(pushTarget ? { pushTarget } : {})
    })
  }
  return callRuntimeRpc<GitPullResult>(
    target,
    'git.fastForward',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      ...(pushTarget ? { pushTarget } : {})
    },
    { timeoutMs: 30_000, responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
  )
}

export async function rebaseRuntimeGitFromBase(
  context: RuntimeGitContext,
  baseRef: string
): Promise<RebaseFromBaseResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.rebaseFromBase({
      worktreePath: resolveLocalWorktreePath(context),
      baseRef,
      connectionId: context.connectionId
    })
  }
  // Older hosts answer { ok: true } only, which reads as no autostash conflict.
  return callRuntimeRpc<RebaseFromBaseResult>(
    target,
    'git.rebaseFromBase',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), baseRef },
    { timeoutMs: REBASE_FROM_BASE_RPC_TIMEOUT_MS }
  )
}

export async function pushRuntimeGit(
  context: RuntimeGitContext,
  args: { publish?: boolean; pushTarget?: GitPushTarget; forceWithLease?: boolean } = {}
): Promise<void> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    await window.api.git.push({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...(context.worktreeId ? { worktreeId: context.worktreeId } : {}),
      ...(args.publish !== undefined ? { publish: args.publish } : {}),
      ...(args.pushTarget !== undefined ? { pushTarget: args.pushTarget } : {}),
      ...(args.forceWithLease !== undefined ? { forceWithLease: args.forceWithLease } : {})
    })
    return
  }
  await callRuntimeRpc(
    target,
    'git.push',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      ...(args.publish !== undefined ? { publish: args.publish } : {}),
      ...(args.pushTarget !== undefined ? { pushTarget: args.pushTarget } : {}),
      ...(args.forceWithLease !== undefined ? { forceWithLease: args.forceWithLease } : {})
    },
    { timeoutMs: 30_000, responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
  )
}

export async function commitRuntimeGit(
  context: RuntimeGitContext,
  message: string
): Promise<GitCommitOutcome> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.commit({
      worktreePath: resolveLocalWorktreePath(context),
      message,
      connectionId: context.connectionId
    })
  }
  return callRuntimeRpc<GitCommitOutcome>(
    target,
    'git.commit',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), message },
    { timeoutMs: 30_000, responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
  )
}

export async function completeRuntimeGitMerge(
  context: RuntimeGitContext
): Promise<GitCommitOutcome> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.completeMerge({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId
    })
  }
  try {
    return await callRuntimeRpc<GitCommitOutcome>(
      target,
      'git.completeMerge',
      { worktree: toRuntimeWorktreeSelector(context.worktreeId) },
      { timeoutMs: 30_000, responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
    )
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      return {
        success: false,
        error: translate(
          'auto.runtime.runtimeGitSyncClient.completeMergeNeedsNewerHost',
          'Completing a merge needs a newer Quibo on this host. Update Quibo on that host.'
        )
      }
    }
    throw error
  }
}
