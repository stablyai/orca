import type { ExecutionHostId } from '#shared/execution-host/execution-host'

/** A Standalone Chats section row the Previous/Next workspace shortcut can land on. */
export type StandaloneChatKeyboardCycleEntry = {
  /** Unique host-qualified row key (`host|workspace` or `host|workspace|sessionId`). */
  readonly entryKey: string
  readonly worktreeId: string
  readonly executionHostId: ExecutionHostId
  readonly isActive: boolean
  readonly open: () => void
}

const NO_ENTRIES: readonly StandaloneChatKeyboardCycleEntry[] = []

let published: { owner: symbol; read: () => readonly StandaloneChatKeyboardCycleEntry[] } | null =
  null

/** The mounted Chats section's rows on screen, in order, read at key press. */
export function publishStandaloneChatsKeyboardCycleEntries(
  owner: symbol,
  read: () => readonly StandaloneChatKeyboardCycleEntry[]
): void {
  published = { owner, read }
}

/** Only the publisher clears, so a remounting section cannot wipe its successor's rows. */
export function clearStandaloneChatsKeyboardCycleEntries(owner: symbol): void {
  if (published?.owner === owner) {
    published = null
  }
}

export function readStandaloneChatsKeyboardCycleEntries(): readonly StandaloneChatKeyboardCycleEntry[] {
  return published?.read() ?? NO_ENTRIES
}
