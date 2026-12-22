import type { RpcContext } from '../core'
import { MOBILE_TASK_FILE_METHODS } from '../server/runtime-rpc-mobile-task-file-methods'

/** A phone's file call that resolves paths against its task folder rather than the checkout. */
export function isMobileTaskFileCall(context: RpcContext, method: string): boolean {
  return (
    context.clientKind === 'mobile' &&
    context.clientCapabilities?.includes('mobile.task-folders.v1') === true &&
    MOBILE_TASK_FILE_METHODS.has(method)
  )
}
