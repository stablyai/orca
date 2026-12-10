// A method answering a client's layout-changing request; with the switch on its reply waits for main's commit and names the frame that shows it.
import type { ZodType } from 'zod'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { startSpan } from '../../observability/tracer'
import { isAgentRpcCaller } from './callers/rpc-caller-identity'
import { defineMethod, type RpcTypedMethod } from './core'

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
  spec: Omit<RpcTypedMethod<TName, TSchema, TResult>, 'answersLayoutWrite'>
): RpcTypedMethod<TName, TSchema, TResult> {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return defineMethod(spec)
  }
  const { handler } = spec
  return defineMethod({
    ...spec,
    answersLayoutWrite: true,
    handler: (params, ctx) => {
      const span =
        spec.name === 'layout.apply'
          ? startSpan('layout.apply.rpc', {
              attributes: { kind: 'persistence', 'layout.command': layoutApplyCommandType(params) }
            })
          : null
      const reply = ctx.runtime
        .answerLayoutWrite(() => handler(params, ctx), ctx.windowKey)
        .then((answer) => (isAgentRpcCaller(ctx.caller) ? withoutFrameSeq(answer) : answer))
        .finally(() => span?.end())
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
