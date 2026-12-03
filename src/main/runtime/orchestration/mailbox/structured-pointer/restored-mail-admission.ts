// Mail restored across a restart goes only to a chat whose agent already runs: recovery starts none.
// A later ordinary delivery to the mailbox (a new message, a check) may start one again, as before.
const restoredMailboxes = new Set<string>()

export function offerRestoredMailOnlyToRunningAgent(mailboxHandle: string): void {
  restoredMailboxes.add(mailboxHandle)
}

export function offerMailToAnyAgent(mailboxHandle: string): void {
  restoredMailboxes.delete(mailboxHandle)
}

export function restoredMailNeedsRunningAgent(mailboxHandle: string): boolean {
  return restoredMailboxes.has(mailboxHandle)
}
