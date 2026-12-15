import type { RpcContext } from '../core'
import { MOBILE_TASK_FILE_METHODS } from './runtime-rpc-mobile-method-routing'

/** A task-file call from a phone that reads task folders. */
export function isMobileTaskFileCall(context: RpcContext, method: string): boolean {
  return (
    context.clientKind === 'mobile' &&
    context.clientCapabilities?.includes('mobile.task-folders.v1') === true &&
    MOBILE_TASK_FILE_METHODS.has(method)
  )
}
