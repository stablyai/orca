import type { GitCommitIdentityPreview } from '../../../../../shared/git/identity/git-commit-identity-preview'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { resolveLocalWorktreePath, type RuntimeGitContext } from './runtime-git-client-context'

export type { GitCommitIdentityPreview } from '../../../../../shared/git/identity/git-commit-identity-preview'

export const GIT_COMMIT_IDENTITY_CHANGED_EVENT = 'orca:git-commit-identity-changed'

export async function readRuntimeGitCommitIdentity(
  context: RuntimeGitContext
): Promise<GitCommitIdentityPreview> {
  try {
    if (context.target.kind === 'local') {
      return await window.api.git.commitIdentity({
        worktreePath: resolveLocalWorktreePath(context),
        connectionId: context.connectionId
      })
    }
    if (context.worktreeId) {
      return await callRuntimeRpc<GitCommitIdentityPreview>(
        context.target,
        'git.commitIdentity',
        { worktree: toRuntimeWorktreeSelector(context.worktreeId) },
        { timeoutMs: 10_000, background: true }
      )
    }
  } catch {
    return { status: 'unavailable' }
  }
  return { status: 'unavailable' }
}
