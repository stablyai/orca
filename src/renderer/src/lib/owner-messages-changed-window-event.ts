import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { hostWindowEvent } from './host-window-event'

/** An agent on this host wrote or removed a message for its owner, or the owner cleared one. */
const ownerMessagesChanged = hostWindowEvent('orca:owner-messages-changed')

export const emitOwnerMessagesChangedWindowEvent = ownerMessagesChanged.emit
export const onOwnerMessagesChanged = ownerMessagesChanged.on

/** A paired web window lists its server under this id too, as the bot catalog does. */
export function emitOwnerMessagesChangedForEnvironment(environmentId: string): void {
  ownerMessagesChanged.emit(toRuntimeExecutionHostId(environmentId))
}
