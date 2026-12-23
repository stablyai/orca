const listeners = new Set<(environmentId: string) => void>()

export function emitGitHubSavedFiltersChanged(environmentId: string): void {
  for (const listener of listeners) {
    listener(environmentId)
  }
}

export function onGitHubSavedFiltersChanged(listener: (environmentId: string) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
