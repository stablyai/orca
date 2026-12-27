import { asLinearAgent } from '../../../../../linear/accounts/linear-connection-choice'
import type { RpcContext, RpcMethodDeclaration } from '../../../core'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'

/** Claude's Linear connection acts as the user, so only a window or phone they use may read with it. */
export function withLinearCaller<T extends RpcMethodDeclaration>(methods: readonly T[]): T[] {
  return methods.map((method) => ({
    ...method,
    handler: (params: never, context: RpcContext) =>
      isPersonRpcCaller(context) && context.orchestrationCaller === undefined
        ? method.handler(params, context)
        : asLinearAgent(() => method.handler(params, context))
  }))
}
