// A method answering a client's layout-changing request; with the switch on its reply waits for main's commit and names the frame that shows it.
import type { ZodType } from 'zod'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { defineMethod, type RpcTypedMethod } from './core'

/** Every layout-changing method is declared here, so its reply never goes out before main commits. */
export function defineLayoutWriteMethod<
  TName extends string,
  TSchema extends ZodType | null,
  TResult extends Promise<object>
>(
  spec: Omit<RpcTypedMethod<TName, TSchema, TResult>, 'answersLayoutWrite'>
): RpcTypedMethod<TName, TSchema, TResult> {
  const { handler } = spec
  return defineMethod({
    ...spec,
    answersLayoutWrite: true,
    // Switch point: a window-owned build answers as before.
    handler: ORCA_LAYOUT_OWNER_IS_MAIN
      ? (params, ctx) =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reply is the handler's result plus frameSeq, which the wire carries and callers may ignore.
          ctx.runtime.answerLayoutWrite(handler(params, ctx)) as TResult
      : handler
  })
}
