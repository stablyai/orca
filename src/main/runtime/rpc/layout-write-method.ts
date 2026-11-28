// A method answering a client's layout-changing request; with the switch on its reply waits for main's commit and names the frame that shows it.
import type { ZodType } from 'zod'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { defineMethod, type RpcTypedMethod } from './core'

/** Every layout-changing method is declared here, so its reply never goes out before main commits. */
export function defineLayoutWriteMethod<
  TName extends string,
  TSchema extends ZodType | null,
  TResult extends object
>(
  spec: Omit<RpcTypedMethod<TName, TSchema, Promise<TResult>>, 'answersLayoutWrite'>
): RpcTypedMethod<TName, TSchema, Promise<TResult & { frameSeq?: number }>> {
  return defineMethod({
    ...spec,
    answersLayoutWrite: true,
    // Switch point: a window-owned build answers as before.
    handler: ORCA_LAYOUT_OWNER_IS_MAIN
      ? (params, ctx) => ctx.runtime.answerLayoutWrite(spec.handler(params, ctx))
      : spec.handler
  })
}
