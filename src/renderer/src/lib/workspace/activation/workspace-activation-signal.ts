// Every accepted workspace activation, a reselect of the open one included, for views that end when
// the user goes anywhere (a store diff misses a reselect, which changes nothing). A refused open
// navigates nowhere, so it never signals.
const listeners = new Set<(workspaceKey: string | null) => void>()

export function onWorkspaceActivation(listener: (workspaceKey: string | null) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Null when what opened is not a selected workspace: a creation in progress, the floating panel. */
export function signalWorkspaceActivation(workspaceKey: string | null): void {
  for (const listener of listeners) {
    listener(workspaceKey)
  }
}

// Every page the user opens (Tasks, Automations, Settings…), the one already in front included, which a
// store diff misses too.
const pageListeners = new Set<() => void>()

export function onPageChosen(listener: () => void): () => void {
  pageListeners.add(listener)
  return () => {
    pageListeners.delete(listener)
  }
}

export function signalPageChosen(): void {
  for (const listener of pageListeners) {
    listener()
  }
}
