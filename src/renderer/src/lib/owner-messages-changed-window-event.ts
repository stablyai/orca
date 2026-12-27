import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { hostWindowEvent } from './host-window-event'

/** An agent on this host wrote or removed a message for its owner, or the owner cleared one. */
const ownerMessagesChanged = hostWindowEvent('orca:owner-messages-changed')

export const emitOwnerMessagesChangedWindowEvent = ownerMessagesChanged.emit
export const onOwnerMessagesChanged = ownerMessagesChanged.on

/** A web client reads its server's messages as its own. */
export function emitOwnerMessagesChangedForEnvironment(environmentId: string): void {
  ownerMessagesChanged.emit(
    isPairedWebClientWindow() ? LOCAL_EXECUTION_HOST_ID : toRuntimeExecutionHostId(environmentId)
  )
}
