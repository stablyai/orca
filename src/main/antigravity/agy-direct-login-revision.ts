// Tracks host `agy` login changes outside Orca's saved-account selection (external terminal
// account switches and in-app `agy acp --login` completions), so usage-limited Antigravity chats
// running on `agy`'s own login release stale quota holds and restart idle `agy acp` processes.

let directLoginRevision = 0
const listeners = new Set<() => void>()

/** Monotonic count of host `agy` login changes observed outside Orca's saved-account selection. */
export function agyDirectLoginRevision(): number {
  return directLoginRevision
}

/** Records a new host `agy` login and notifies usage-limit and idle-session subscribers. */
export function noteAgyDirectLoginChanged(): void {
  directLoginRevision += 1
  for (const listener of listeners) {
    listener()
  }
}

/** Subscribes to direct host `agy` login changes; returns the unsubscribe callback. */
export function onAgyDirectLoginChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Test-only reset for isolated unit tests. */
export function resetAgyDirectLoginRevisionForTesting(): void {
  directLoginRevision = 0
  listeners.clear()
}
