type WorkspaceSleepListener = (worktreeId: string) => void

const JUST_SLEPT_MS = 2_000
const listeners = new Set<WorkspaceSleepListener>()
const justSlept = new Set<string>()

/** Someone put a workspace to sleep. Starts it has no terminal for yet are the listener's to end. */
export function onWorkspaceSleep(listener: WorkspaceSleepListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** For a start asked for before the sleep that listens only after it. */
export function justSleptWorkspaces(): readonly string[] {
  return [...justSlept]
}

export function notifyWorkspaceSleep(worktreeId: string): void {
  justSlept.add(worktreeId)
  setTimeout(() => justSlept.delete(worktreeId), JUST_SLEPT_MS).unref()
  listeners.forEach((listener) => listener(worktreeId))
}
