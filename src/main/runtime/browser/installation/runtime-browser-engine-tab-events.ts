const engineTabsChangedListeners = new Set<() => void>()

/** Subscribes to out-of-process browser engine tab inventory or lifecycle changes. */
export function onRuntimeBrowserEngineTabsChanged(listener: () => void): () => void {
  engineTabsChangedListeners.add(listener)
  return () => {
    engineTabsChangedListeners.delete(listener)
  }
}

/** Notifies subscribers that an out-of-process browser engine's live tabs changed. */
export function notifyRuntimeBrowserEngineTabsChanged(): void {
  for (const listener of Array.from(engineTabsChangedListeners)) {
    try {
      listener()
    } catch (error) {
      console.warn('[browser] Engine tabs-changed listener failed:', error)
    }
  }
}
