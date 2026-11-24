// Lets the runtime refuse new mail or custody for a chat closed to new work (a bot chat being ended,
// or ended), inside the same write that would have taken it, so a refusal leaves no effect.
// It imports nothing: test setup loads it for every test file to clear the guard.

/** `mail`: a message to this mailbox; `custody`: a Dispatch assignee or Run coordinator handle. */
export type ChatCustodyWrite = 'mail' | 'custody'

/** The orchestration database the write runs in, as far as this module needs to know it. */
type ChatCustodyDb = { readonly db: unknown }

/** Method syntax, so a guard that reads the full orchestration database is accepted here. */
type Guard = {
  check(db: ChatCustodyDb, handle: string, write: ChatCustodyWrite): void
}['check']

let guard: Guard | null = null

export function installChatCustodyGuard(next: Guard | null): void {
  guard = next
}

/** Throws when the runtime refuses this write; called inside the write's transaction. */
export function guardChatCustody(
  db: ChatCustodyDb,
  handle: string | null | undefined,
  write: ChatCustodyWrite
): void {
  if (guard && handle) {
    guard(db, handle, write)
  }
}
