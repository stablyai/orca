import type { HostScopedWorktreeKey } from '../../../../shared/worktree/host-qualified-identity'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { RuntimeWorktreeLifecycleEvents } from '../../workspaces/lifecycle/runtime-worktree-lifecycle-events'
import type { RuntimeWorktreeTerminalSleepState } from '../records/runtime-terminal-state-records'

function snapshot(state?: RuntimeWorktreeTerminalSleepState): 'awake' | 'sleeping' | 'unknown' {
  return !state ? 'awake' : state.phase === 'sleeping' ? 'sleeping' : 'unknown'
}

export class WorktreeSleepStates {
  private readonly states = new Map<HostScopedWorktreeKey, RuntimeWorktreeTerminalSleepState>()
  readonly records: ReadonlyMap<HostScopedWorktreeKey, RuntimeWorktreeTerminalSleepState> =
    this.states
  private readonly changes = new RuntimeWorktreeLifecycleEvents<void>()

  localSnapshot(key: HostScopedWorktreeKey) {
    return snapshot(this.states.get(key))
  }

  onLocalChange(listener: () => void): () => void {
    return this.changes.on(listener)
  }

  update(key: HostScopedWorktreeKey, state?: RuntimeWorktreeTerminalSleepState): void {
    const previous = this.states.get(key)
    if (state) {
      this.states.set(key, state)
    } else {
      this.states.delete(key)
    }
    // PTY commits may precede resume persistence; readers need the queryable state, not the PTY event.
    if (
      snapshot(previous) !== snapshot(state) &&
      getExecutionHostIdFromWorktreeHostIdentity(key) === 'local'
    ) {
      this.changes.emit()
    }
  }
}
