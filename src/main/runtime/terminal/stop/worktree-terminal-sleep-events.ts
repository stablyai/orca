import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeWorktreeTerminalSleepState } from '../records/runtime-terminal-state-records'

/** What a client connecting now must hear of the sleeps in progress and done. */
export function terminalSleepClientEvents(
  states: Iterable<RuntimeWorktreeTerminalSleepState>
): RuntimeClientEvent[] {
  const events: RuntimeClientEvent[] = []
  const sleepStates = [...states].sort((a, b) => a.worktreeId.localeCompare(b.worktreeId))
  for (const state of sleepStates) {
    const committedPtyIds = new Set(state.ptyIds)
    if (state.phase === 'stopping') {
      const pendingPtyIds = Object.keys(state.terminalHandlesByPtyId)
        .filter((ptyId) => !committedPtyIds.has(ptyId))
        .sort()
      if (pendingPtyIds.length > 0) {
        events.push({
          type: 'worktreeTerminalSleepState',
          worktreeId: state.worktreeId,
          generation: state.generation,
          phase: 'started',
          ptyIds: pendingPtyIds,
          terminalHandles: recordedTerminalSleepHandles(pendingPtyIds, state.terminalHandlesByPtyId)
        })
      }
    }
    if (state.ptyIds.length > 0) {
      events.push({
        type: 'worktreeTerminalSleepState',
        worktreeId: state.worktreeId,
        generation: state.generation,
        phase: 'committed',
        ptyIds: [...state.ptyIds].sort(),
        terminalHandles: recordedTerminalSleepHandles(state.ptyIds, state.terminalHandlesByPtyId)
      })
    }
  }
  return events
}

export function recordedTerminalSleepHandles(
  ptyIds: Iterable<string>,
  terminalHandlesByPtyId: Readonly<Record<string, readonly string[]>>
): string[] {
  return [...new Set([...ptyIds].flatMap((ptyId) => terminalHandlesByPtyId[ptyId] ?? []))].sort()
}
