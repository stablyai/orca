import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'

// An agent turn or shell command just finished in a worktree; that repo's git-common owners re-check it (throttled).
type RepoActivityListener = () => void

export type RepoActivitySubscription = {
  /** Replaces the repos this listener hears; an event reaches only the listeners of its repo. */
  setRepoIds: (repoIds: Iterable<string>) => void
  unsubscribe: () => void
}

const listenersByRepoId = new Map<string, Set<RepoActivityListener>>()
const anyRepoListeners = new Set<(repoId: string) => void>()

/** Hears every repo, for a host that keeps no per-repo watch. */
export function onAnyRepoActivity(listener: (repoId: string) => void): () => void {
  anyRepoListeners.add(listener)
  return () => {
    anyRepoListeners.delete(listener)
  }
}

export function notifyWorktreeActivity(worktreeId: string | undefined): void {
  if (!worktreeId || (listenersByRepoId.size === 0 && anyRepoListeners.size === 0)) {
    return
  }
  const repoId = getRepoIdFromWorktreeId(physicalWorkspaceOf(worktreeId))
  for (const listener of anyRepoListeners) {
    listener(repoId)
  }
  const listeners = listenersByRepoId.get(repoId)
  if (!listeners) {
    return
  }
  for (const listener of Array.from(listeners)) {
    listener()
  }
}

export function onRepoActivity(listener: RepoActivityListener): RepoActivitySubscription {
  let repoIds = new Set<string>()
  const remove = (repoId: string): void => {
    const listeners = listenersByRepoId.get(repoId)
    listeners?.delete(listener)
    if (listeners?.size === 0) {
      listenersByRepoId.delete(repoId)
    }
  }
  return {
    setRepoIds: (next) => {
      const nextIds = new Set(next)
      for (const repoId of repoIds) {
        if (!nextIds.has(repoId)) {
          remove(repoId)
        }
      }
      for (const repoId of nextIds) {
        let listeners = listenersByRepoId.get(repoId)
        if (!listeners) {
          listeners = new Set()
          listenersByRepoId.set(repoId, listeners)
        }
        listeners.add(listener)
      }
      repoIds = nextIds
    },
    unsubscribe: () => {
      for (const repoId of repoIds) {
        remove(repoId)
      }
      repoIds = new Set()
    }
  }
}
