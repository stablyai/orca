import type { RecipeVmOpening, RecipeVmState } from './recipe-vm-operations'

/** Desktop main publishes the runtime's single owner of recipe VM wakes (WorkspaceSleepCoordinator)
 *  to the environment transport and RPC; a host without one advertises no wake and wakes nothing. */
export type RecipeVmWaker = {
  /** Where the VM stands; `recordSuspended` is what its stored record says. */
  state: (workspaceId: string, recordSuspended: boolean) => RecipeVmState
  /** A client opened the workspace while its VM is up: a sleep on its way leaves the VM up. */
  noteOpened: (workspaceId: string) => void
  /** Holds a client's open of the workspace until the VM is up, a later Sleep wins, or the hold
   *  runs out. */
  holdOpen: (
    workspaceId: string,
    recordSuspended: boolean,
    timeoutMs: number,
    signal?: AbortSignal
  ) => Promise<RecipeVmOpening>
  /** Holds an open of the workspace behind a saved environment (id or name) for the CLI. */
  openEnvironment: (selector: string) => Promise<RecipeVmOpening>
}

let registered: RecipeVmWaker | null = null
const wakeStateListeners = new Set<() => void>()

export function registerRecipeVmWaker(waker: RecipeVmWaker | null): void {
  registered = waker
}

export function getRecipeVmWaker(): RecipeVmWaker | null {
  return registered
}

export function onRecipeVmWakeStateChanged(listener: () => void): () => void {
  wakeStateListeners.add(listener)
  return () => wakeStateListeners.delete(listener)
}

export function notifyRecipeVmWakeStateChanged(): void {
  for (const listener of wakeStateListeners) {
    try {
      listener()
    } catch {
      // Never fail a VM wake transition because a listener threw.
    }
  }
}
