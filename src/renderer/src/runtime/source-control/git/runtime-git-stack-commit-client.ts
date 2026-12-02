import type {
  StackCommitEditability,
  StackCommitEditTarget,
  StackCommitFileRewriteRequest,
  StackCommitFileRewriteResult
} from '../../../../../shared/git/history/stack-commit-edit-types'
import { REBASE_FROM_BASE_RPC_TIMEOUT_MS } from '../../../../../shared/git/remotes/git-rebase-source'
import { resolveLocalWorktreePath, type RuntimeGitContext } from './runtime-git-client-context'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'

export async function getRuntimeGitStackCommitEditability(
  context: RuntimeGitContext,
  target: StackCommitEditTarget
): Promise<StackCommitEditability> {
  if (context.target.kind === 'local' || !context.worktreeId) {
    return window.api.git.stackCommitEditability({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...target
    })
  }
  return callRuntimeRpc<StackCommitEditability>(
    context.target,
    'git.stackCommitEditability',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), ...target },
    { timeoutMs: 30_000 }
  )
}

export async function rewriteRuntimeGitStackCommitFile(
  context: RuntimeGitContext,
  request: StackCommitFileRewriteRequest
): Promise<StackCommitFileRewriteResult> {
  if (context.target.kind === 'local' || !context.worktreeId) {
    return window.api.git.rewriteStackCommitFile({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...request
    })
  }
  return callRuntimeRpc<StackCommitFileRewriteResult>(
    context.target,
    'git.rewriteStackCommitFile',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), ...request },
    { timeoutMs: REBASE_FROM_BASE_RPC_TIMEOUT_MS }
  )
}
