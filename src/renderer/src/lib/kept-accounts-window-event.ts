import { hostWindowEvent } from './host-window-event'

/** A host's Claude accounts, or which one its chats keep, changed. */
const keptAccounts = hostWindowEvent('orca:kept-accounts')

export const emitKeptAccounts = keptAccounts.emit
export const onKeptAccounts = keptAccounts.on
