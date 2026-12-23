// Every accepted workspace activation, a reselect of the open one included, for views that end when
// the user goes anywhere (a store diff misses a reselect, which changes nothing). A refused open
// navigates nowhere, so it never signals.
const listeners = new Set<() => void>()

export function onWorkspaceActivation(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function signalWorkspaceActivation(): void {
  for (const listener of listeners) {
    listener()
  }
}
