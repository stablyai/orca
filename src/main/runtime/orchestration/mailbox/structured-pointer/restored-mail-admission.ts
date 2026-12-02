// Restored recovery may not start an agent; ordinary mail takes ownership of that decision.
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
