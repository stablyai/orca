import type { ZodType } from 'zod'
import { defineMethod, type RpcContext, type RpcTypedMethod } from '../../../core'
import type { RuntimeGitCommands } from '../../../../integrations/git/orca-runtime-git'

type GitUserActContext = Pick<RpcContext, 'pairedDeviceId' | 'clientId'> & {
  runtime: RuntimeGitCommands
}

/**
 * defineMethod for a git.* mutation: it only runs on a user's or tool's explicit act, so it may start
 * a stopped WSL distro, and passive reads trust the distro again once it settles (E9).
 */
export function defineGitUserActMethod<
  TName extends string,
  TSchema extends ZodType<{ worktree: string }>,
  TResult
>(
  spec: Omit<RpcTypedMethod<TName, TSchema, Promise<TResult>>, 'handler'> & {
    handler: (
      params: Parameters<RpcTypedMethod<TName, TSchema, Promise<TResult>>['handler']>[0],
      ctx: GitUserActContext
    ) => Promise<TResult>
  }
): RpcTypedMethod<TName, TSchema, Promise<TResult>> {
  return defineMethod({
    ...spec,
    handler: (params, ctx) =>
      ctx.runtime.runRuntimeGitUserAct(params.worktree, (runtime) =>
        spec.handler(params, {
          runtime,
          pairedDeviceId: ctx.pairedDeviceId,
          clientId: ctx.clientId
        })
      )
  })
}
