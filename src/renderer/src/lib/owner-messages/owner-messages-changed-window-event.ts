import { hostWindowEvent } from '../host-window-event'

const ownerMessagesChanged = hostWindowEvent('orca:owner-messages-changed')

export const emitOwnerMessagesChangedWindowEvent = ownerMessagesChanged.emit
export const onOwnerMessagesChanged = ownerMessagesChanged.on
