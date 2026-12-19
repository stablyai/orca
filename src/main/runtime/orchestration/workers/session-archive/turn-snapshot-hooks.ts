/**
 * The state a worker's turn left, captured at its turn fence: HEAD plus every uncommitted and
 * untracked change as one commit, without touching the worktree. `tree` is the diff hash: an
 * unchanged tree means nothing changed since the last fence.
 */
export type TurnSnapshot = {
  dispatchId: string
  taskId: string
  worktreePath: string
  head: string
  /** The commit to review: the snapshot when there were changes, else `head`. */
  commit: string
  tree: string
  /** The base the work is cut from, when the start named one. */
  baseSha: string | null
}

type TurnSnapshotListener = (snapshot: TurnSnapshot) => void

const listeners: TurnSnapshotListener[] = []

/** Review and others learn of every turn that ended, with the exact state it left. */
export function onTurnSnapshot(listener: TurnSnapshotListener): () => void {
  listeners.push(listener)
  return () => {
    const at = listeners.indexOf(listener)
    if (at !== -1) {
      listeners.splice(at, 1)
    }
  }
}

export function hasTurnSnapshotListeners(): boolean {
  return listeners.length > 0
}

export function emitTurnSnapshot(snapshot: TurnSnapshot): void {
  for (const listener of listeners) {
    try {
      listener(snapshot)
    } catch (error) {
      console.warn('[orchestration] a turn snapshot listener failed', snapshot.dispatchId, error)
    }
  }
}
