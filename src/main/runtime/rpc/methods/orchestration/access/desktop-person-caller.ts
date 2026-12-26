import type { RpcContext } from '../../../core'
import { isPersonCaller } from './worker-approval-access'

export const isPairedDesktopPerson = (ctx: RpcContext): boolean =>
  ctx.callerScope?.kind === 'runtime-paired' &&
  !ctx.callerScope.browser &&
  ctx.caller?.kind === 'paired-device' &&
  isPersonCaller(ctx)

/** A person at this computer's Orca window or a paired one; never the orca CLI, a phone or a browser. */
export const isDesktopPerson = (ctx: RpcContext): boolean =>
  !ctx.plugin && (ctx.caller?.kind === 'desktop' || isPairedDesktopPerson(ctx))
