// A method answering a client's layout-changing request; its reply waits for main's commit and names the frame that shows it.
import type { ZodType } from 'zod'
import { startSpan } from '../../observability/tracer'
import { isAgentRpcCaller } from './callers/rpc-caller-identity'
import { defineMethod, type RpcTypedMethod } from './core'
import { rememberClientWrite } from './methods/client-writes/client-write-answers'

function layoutApplyCommandType(params: unknown): string {
  if (
    params &&
    typeof params === 'object' &&
    'command' in params &&
    params.command &&
    typeof params.command === 'object' &&
    'type' in params.command &&
    typeof params.command.type === 'string'
  ) {
    return params.command.type
  }
  return 'unknown'
}

/** Every layout-changing method is declared here, so its reply never goes out before main commits. */
export function defineLayoutWriteMethod<
  TName extends string,
  TSchema extends ZodType | null,
  TResult extends Promise<object>
>(
  spec: Omit<RpcTypedMethod<TName, TSchema, TResult>, 'answersLayoutWrite'> & {
    agentWriteId?: (
      params: Parameters<RpcTypedMethod<TName, TSchema, TResult>['handler']>[0]
    ) => string | undefined
  }
): RpcTypedMethod<TName, TSchema, TResult> {
  const { handler, agentWriteId, ...declaration } = spec
  return defineMethod({
    ...declaration,
    answersLayoutWrite: true,
    handler: (params, ctx) => {
      const span =
        spec.name === 'layout.apply'
          ? startSpan('layout.apply.rpc', {
              attributes: { kind: 'persistence', 'layout.command': layoutApplyCommandType(params) }
            })
          : null
      const agent = isAgentRpcCaller(ctx.caller)
      const id = agent ? agentWriteId?.(params) : undefined
      const write = () =>
        ctx.runtime.parts.layout
          .answerLayoutWrite(() => handler(params, ctx), ctx.windowKey)
          .then((answer) => (agent ? withoutFrameSeq(answer) : answer))
          .finally(() => span?.end())
      // The recovered answer must wait for the same layout commit as the original reply.
      const reply = rememberClientWrite(spec.name, id, ctx, write)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reply is the handler's result, plus frameSeq for callers that draw frames.
      return reply as TResult
    }
  })
}

/** The CLI draws no frames: its JSON stays as it was before main owned the layout. */
function withoutFrameSeq<T extends { frameSeq: number }>(reply: T): Omit<T, 'frameSeq'> {
  const { frameSeq, ...rest } = reply
  void frameSeq
  return rest
}
