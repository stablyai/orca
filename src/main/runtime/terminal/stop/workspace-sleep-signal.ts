type WorkspaceSleepListener = (worktreeId: string) => void

const listeners = new Set<WorkspaceSleepListener>()

/** Someone put a workspace to sleep. Starts it has no terminal for yet are the listener's to end. */
export function onWorkspaceSleep(listener: WorkspaceSleepListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function notifyWorkspaceSleep(worktreeId: string): void {
  listeners.forEach((listener) => listener(worktreeId))
}
