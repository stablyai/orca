import type {
  WorkspaceSessionOperationListener,
  WorkspaceSessionWriteListener
} from '../workspace-sessions/workspace-session-write-listeners'
import type {
  StateWriteListener,
  StateWriteOptions,
  WorktreeMetaWriteListener
} from './write-scheduling'

export function observe<T>(listeners: Set<T>, listener: T): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Observers of in-memory profile writes, told in the order they subscribed. */
export class ProfileWriteListeners {
  private readonly session = new Set<WorkspaceSessionWriteListener>()
  private readonly sessionOperation = new Set<WorkspaceSessionOperationListener>()
  private readonly state = new Set<StateWriteListener>()
  private readonly worktreeMeta = new Set<WorktreeMetaWriteListener>()

  onSessionWritten(listener: WorkspaceSessionWriteListener): () => void {
    return observe(this.session, listener)
  }

  onSessionOperationEnded(listener: WorkspaceSessionOperationListener): () => void {
    return observe(this.sessionOperation, listener)
  }

  onStateWritten(listener: StateWriteListener): () => void {
    return observe(this.state, listener)
  }

  onWorktreeMetaWritten(listener: WorktreeMetaWriteListener): () => void {
    return observe(this.worktreeMeta, listener)
  }

  sessionWritten(...write: Parameters<WorkspaceSessionWriteListener>): void {
    for (const listener of this.session) {
      listener(...write)
    }
  }

  sessionOperationEnded(...write: Parameters<WorkspaceSessionOperationListener>): void {
    for (const listener of this.sessionOperation) {
      // Committed writes must survive a failed observer and still notify the remaining observers.
      try {
        listener(...write)
      } catch (error) {
        console.warn('[persistence] workspace-session operation listener failed:', error)
      }
    }
  }

  stateWritten(dirtyDomains: readonly string[] | undefined, options?: StateWriteOptions): void {
    for (const listener of this.state) {
      try {
        listener(dirtyDomains, options)
      } catch (error) {
        // The state already changed; one observer's failure must not hide it from the rest or skip its save.
        console.error('[store] state write listener failed:', error)
      }
    }
  }

  worktreeMetaWritten(write: Parameters<WorktreeMetaWriteListener>[0]): void {
    for (const listener of this.worktreeMeta) {
      try {
        listener(write)
      } catch (error) {
        // The row is already written; an observer's failure must not report the write as failed.
        console.error('[worktree-meta] write listener failed:', error)
      }
    }
  }
}
