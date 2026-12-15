import { GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS } from '../../../../../shared/git/commands/git-write-rpc-timeout'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { resolveRuntimeWorktreeByPath } from '../workspaces/web-runtime-worktree-catalog'

export async function callGitWriteRpc<TResult>(
  method: string,
  worktreePath: string,
  params: Record<string, unknown> = {}
): Promise<TResult> {
  const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
  return callRuntimeResult<TResult>(
    method,
    { worktree: toRuntimeWorktreeSelector(worktree.id), ...params },
    undefined,
    GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS
  )
}
