import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import { recordedTerminalSleepHandles } from './worktree-terminal-sleep-events'

export type SleptPtyCommitHost = {
  /** Marks the pane that names this terminal as asleep. */
  markPaneSleeping(ptyId: string): void
  emitClientEvent(event: RuntimeClientEvent): void
}

/** Moves stopped terminals from pending to asleep, and tells clients once per terminal. */
export function commitSleptPtys(
  host: SleptPtyCommitHost,
  args: {
    worktreeId: string
    generation: number
    ptyIds: readonly string[]
    pendingPtyIds: Set<string>
    committedPtyIds: Set<string>
    terminalHandlesByPtyId: Readonly<Record<string, readonly string[]>>
  }
): void {
  const newlyCommittedPtyIds = [...new Set(args.ptyIds)]
    .filter((ptyId) => !args.committedPtyIds.has(ptyId))
    .sort()
  for (const ptyId of newlyCommittedPtyIds) {
    args.pendingPtyIds.delete(ptyId)
    args.committedPtyIds.add(ptyId)
  }
  if (newlyCommittedPtyIds.length === 0) {
    return
  }
  for (const ptyId of newlyCommittedPtyIds) {
    host.markPaneSleeping(ptyId)
  }
  host.emitClientEvent({
    type: 'worktreeTerminalSleepState',
    worktreeId: args.worktreeId,
    generation: args.generation,
    phase: 'committed',
    ptyIds: newlyCommittedPtyIds,
    terminalHandles: recordedTerminalSleepHandles(newlyCommittedPtyIds, args.terminalHandlesByPtyId)
  })
}
