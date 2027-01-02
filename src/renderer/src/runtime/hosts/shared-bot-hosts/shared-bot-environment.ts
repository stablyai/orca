import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import { sharedBotHostFor } from './shared-bot-host-catalog'

/** Whether `environmentId` is known to be a shared agent's host. Its status says so before main has
 *  listed the shares; a paired server is never taken for one. */
export function isSharedBotEnvironment(environmentId: string): boolean {
  return (
    sharedBotHostFor({ kind: 'environment', environmentId }) !== null ||
    readAppRuntimeStatuses().get(environmentId)?.snapshot?.sharedHost === true
  )
}
