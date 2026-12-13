import { GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS } from '../../../../../shared/git/commands/git-write-rpc-timeout'
import type {
  GitDeleteUpstreamBranchRequest,
  GitDeleteUpstreamBranchResult
} from '../../../../../shared/git/remotes/git-upstream-branch-delete'
import {
  GIT_DELETE_UPSTREAM_BRANCH_RUNTIME_CAPABILITY,
  GIT_DELETE_UPSTREAM_BRANCH_UPDATE_REQUIRED_MESSAGE
} from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { resolveLocalWorktreePath, type RuntimeGitContext } from './runtime-git-client-context'
import { assertRuntimeEnvironmentCapability } from '../../rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'

export async function deleteRuntimeGitUpstreamBranch(
  context: RuntimeGitContext,
  request: GitDeleteUpstreamBranchRequest
): Promise<GitDeleteUpstreamBranchResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.deleteUpstreamBranch({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...request
    })
  }
  await assertRuntimeEnvironmentCapability(
    target.environmentId,
    GIT_DELETE_UPSTREAM_BRANCH_RUNTIME_CAPABILITY,
    GIT_DELETE_UPSTREAM_BRANCH_UPDATE_REQUIRED_MESSAGE
  )
  return callRuntimeRpc<GitDeleteUpstreamBranchResult>(
    target,
    'git.deleteUpstreamBranch',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), ...request },
    { timeoutMs: 30_000, responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
  )
}
