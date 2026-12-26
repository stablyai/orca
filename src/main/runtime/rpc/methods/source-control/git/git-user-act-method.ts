import type { ZodType } from 'zod'
import type { DeclaresCallers } from '../../../callers/rpc-method-callers'
import { defineMethod, type RpcTypedMethod } from '../../../core'

/**
 * defineMethod for a git.* mutation: it only runs on a user's or tool's explicit act, so it may start
 * a stopped WSL distro, and passive reads trust the distro again once it settles.
 */
export function defineGitUserActMethod<
  TName extends string,
  TSchema extends ZodType<{ worktree: string }>,
  TResult
>(
  spec: RpcTypedMethod<TName, TSchema, Promise<TResult>> & DeclaresCallers<TName>
): RpcTypedMethod<TName, TSchema, Promise<TResult>> {
  return defineMethod({
    ...spec,
    handler: (params, ctx) =>
      ctx.runtime.runRuntimeGitUserAct(params.worktree, () => spec.handler(params, ctx))
  })
}
