import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

/** `terminals` is the caller's census of the PTY map, counted in its own raw-read baseline row.
 *  A headless host fills its tab list only when a client asks for it; after an Orca restart with nothing
 *  attached, the watchdog asks for every workspace that has a live terminal here, as a client's list would. */
export function hydrateChatAgentWorktrees(
  terminals: Iterable<RuntimePtyWorktreeRecord>,
  hydrated: Set<string>,
  host: {
    hasTabs: (worktreeId: string) => boolean
    hydrate: (
      worktreeId: string,
      options?: { allowAttachedWindow: true; onlyRuntimeOwnedTerminals: true }
    ) => void
  }
): void {
  for (const pty of terminals) {
    const { worktreeId } = pty
    if (
      pty.connected &&
      pty.connectionId === null &&
      !host.hasTabs(worktreeId) &&
      !hydrated.has(worktreeId)
    ) {
      // Once per workspace: one with no tabs to restore would otherwise be read again every heartbeat.
      hydrated.add(worktreeId)
      host.hydrate(worktreeId, { allowAttachedWindow: true, onlyRuntimeOwnedTerminals: true })
      host.hydrate(worktreeId)
    }
  }
}
