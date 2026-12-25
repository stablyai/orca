import { worktreeIdentityKey } from '../../../../shared/worktree/id'

type WorkspaceSleepListener = (worktreeId: string) => void

const MAX_WORKSPACES = 256
const listeners = new Set<WorkspaceSleepListener>()
const sleptAt = new Map<string, number>()

/** Someone put a workspace to sleep. Starts it has no terminal for yet are the listener's to end. */
export function onWorkspaceSleep(listener: WorkspaceSleepListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Whether the workspace was put to sleep after `since` (Date.now()). */
export function workspaceSleptSince(worktreeId: string, since: number): boolean {
  return (sleptAt.get(worktreeIdentityKey(worktreeId)) ?? -1) >= since
}

export function notifyWorkspaceSleep(worktreeId: string): void {
  const key = worktreeIdentityKey(worktreeId)
  sleptAt.delete(key)
  sleptAt.set(key, Date.now())
  if (sleptAt.size > MAX_WORKSPACES) {
    sleptAt.delete(sleptAt.keys().next().value!)
  }
  listeners.forEach((listener) => listener(worktreeId))
}
