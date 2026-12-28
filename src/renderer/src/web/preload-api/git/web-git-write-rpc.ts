import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { resolveRuntimeWorktreeByPath } from '../workspaces/web-runtime-worktree-catalog'

/** Callers of these two drop the host's receipt. */
export async function callGitWriteRpc<Method extends 'git.fetch' | 'git.push'>(
  method: Method,
  worktreePath: string,
  params: Omit<RpcSendParams<Method>, 'worktree'>
): Promise<void>
export async function callGitWriteRpc<Method extends TypedReplyMethod>(
  method: Method,
  worktreePath: string,
  params?: Omit<RpcSendParams<Method>, 'worktree'>
): Promise<RpcResultByMethod[Method]>
export async function callGitWriteRpc(
  method: TypedReplyMethod,
  worktreePath: string,
  params: Record<string, unknown> = {}
): Promise<unknown> {
  const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
  return callRuntimeResult<unknown>(method, {
    worktree: toRuntimeWorktreeSelector(worktree.id),
    ...params
  })
}
