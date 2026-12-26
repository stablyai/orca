import { WorktreeSleepStateMap } from './worktree-terminal-sleep-key'
import type { HostScopedWorktreeKey } from '../../../../shared/worktree/host-qualified-identity'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { RuntimeWorktreeLifecycleEvents } from '../../workspaces/lifecycle/runtime-worktree-lifecycle-events'
import type { RuntimeWorktreeTerminalSleepState } from '../records/runtime-terminal-state-records'

function snapshot(state?: RuntimeWorktreeTerminalSleepState): 'awake' | 'sleeping' | 'unknown' {
  return !state ? 'awake' : state.phase === 'sleeping' ? 'sleeping' : 'unknown'
}

export class WorktreeSleepStates extends WorktreeSleepStateMap<RuntimeWorktreeTerminalSleepState> {
  private readonly changes = new RuntimeWorktreeLifecycleEvents<void>()

  localSnapshot(key: HostScopedWorktreeKey) {
    return snapshot(this.get(key))
  }

  onLocalChange(listener: () => void): () => void {
    return this.changes.on(listener)
  }

  override set(key: HostScopedWorktreeKey, state: RuntimeWorktreeTerminalSleepState): this {
    const previous = this.get(key)
    super.set(key, state)
    this.changed(key, previous, state)
    return this
  }

  override delete(key: HostScopedWorktreeKey): boolean {
    const previous = this.get(key)
    if (!super.delete(key)) {
      return false
    }
    this.changed(key, previous)
    return true
  }

  override clear(): void {
    const local = [...this.keys()].some(
      (key) => getExecutionHostIdFromWorktreeHostIdentity(key) === 'local'
    )
    super.clear()
    if (local) {
      this.changes.emit()
    }
  }

  private changed(
    key: HostScopedWorktreeKey,
    previous?: RuntimeWorktreeTerminalSleepState,
    state?: RuntimeWorktreeTerminalSleepState
  ): void {
    // PTY commits may precede resume persistence; readers need the queryable state, not the PTY event.
    if (
      snapshot(previous) !== snapshot(state) &&
      getExecutionHostIdFromWorktreeHostIdentity(key) === 'local'
    ) {
      this.changes.emit()
    }
  }
}
