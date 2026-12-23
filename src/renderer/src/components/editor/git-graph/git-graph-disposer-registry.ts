// Zero-dep synchronous disposer registry so closing a git-graph tab invalidates pending lookups without importing git-graph at boot.
const disposersByTabId = new Map<string, () => void>()

export function registerGitGraphHistoryDisposer(tabId: string, dispose: () => void): void {
  disposersByTabId.set(tabId, dispose)
}

export function disposeRegisteredGitGraphHistory(tabId: string): void {
  const dispose = disposersByTabId.get(tabId)
  if (!dispose) {
    return
  }
  disposersByTabId.delete(tabId)
  dispose()
}
