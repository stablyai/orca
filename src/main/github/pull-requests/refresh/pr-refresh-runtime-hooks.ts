import type { PRRefreshOutcomeObserver } from './pr-refresh-event-publisher'

export type PRRefreshCoordinatorHooks = {
  retimeForCadence: () => void
  pruneWorktreeAliases: (worktreeId: string) => void
  addOutcomeObserver: (observer: PRRefreshOutcomeObserver) => () => void
}

let registeredHooks: PRRefreshCoordinatorHooks | null = null
const pendingObservers = new Map<PRRefreshOutcomeObserver, () => void>()

/** Connects lazy callers once pr-refresh-coordinator loads, replaying any queued observers. */
export function registerPRRefreshCoordinatorHooks(hooks: PRRefreshCoordinatorHooks): void {
  registeredHooks = hooks
  for (const observer of pendingObservers.keys()) {
    const unsub = hooks.addOutcomeObserver(observer)
    pendingObservers.set(observer, unsub)
  }
}

export function retimePRRefreshesForCadenceIfLoaded(): void {
  registeredHooks?.retimeForCadence()
}

export function pruneWorktreePRRefreshAliasesIfLoaded(worktreeId: string): void {
  registeredHooks?.pruneWorktreeAliases(worktreeId)
}

export function addPRRefreshOutcomeObserverLazy(observer: PRRefreshOutcomeObserver): () => void {
  if (registeredHooks) {
    return registeredHooks.addOutcomeObserver(observer)
  }
  pendingObservers.set(observer, () => {})
  return () => {
    const unsub = pendingObservers.get(observer)
    pendingObservers.delete(observer)
    unsub?.()
  }
}
