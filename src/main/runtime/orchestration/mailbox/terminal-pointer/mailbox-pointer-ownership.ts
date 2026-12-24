/** All the mailboxes a terminal delivers into: its own direct handle, a Run it coordinates, or a Dispatch. */
export function mailboxAddressOwnedByTerminal(mailbox: string, ownDirect: boolean): boolean {
  return ownDirect || mailbox.startsWith('run:') || mailbox.startsWith('dispatch:')
}
