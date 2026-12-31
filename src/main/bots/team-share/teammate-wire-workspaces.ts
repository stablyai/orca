// A teammate's admitted method answers through `toWireWorkspaces` (teammate-wire-workspace-values.ts).
import type { RpcMethod, RpcStreamingMethod } from '../../runtime/rpc/core'
import { isStreamingMethod } from '../../runtime/rpc/core'
import { toWireWorkspaces } from './teammate-wire-workspace-values'

/** A teammate's admitted method, its answers (or streamed frames) through `toWireWorkspaces`. */
export function withWireWorkspaces<M extends RpcMethod | RpcStreamingMethod>(method: M): M {
  if (isStreamingMethod(method)) {
    const handler: RpcStreamingMethod['handler'] = (params, context, emit) =>
      method.handler(params, context, (result) => emit(toWireWorkspaces(result)))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the handler is replaced, with one of the same signature.
    return { ...method, handler } as M
  }
  const handler: RpcMethod['handler'] = async (params, context) =>
    toWireWorkspaces(await method.handler(params, context))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the handler is replaced, with one of the same signature.
  return { ...method, handler } as M
}
