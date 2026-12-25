const mountedLeafClosersByTabId = new Map<string, (leafId: string) => boolean>()

/** Registers a mounted TerminalPane's direct leaf closer so callers can close one split pane without tearing down its siblings. */
export function registerMountedTerminalLeafCloser(
  tabId: string,
  closeLeaf: (leafId: string) => boolean
): () => void {
  mountedLeafClosersByTabId.set(tabId, closeLeaf)
  return () => {
    if (mountedLeafClosersByTabId.get(tabId) === closeLeaf) {
      mountedLeafClosersByTabId.delete(tabId)
    }
  }
}

/** Closes a single leaf in a currently mounted terminal tab. Returns false when the tab or leaf is not mounted. */
export function closeMountedTerminalLeaf(tabId: string, leafId: string): boolean {
  return mountedLeafClosersByTabId.get(tabId)?.(leafId) ?? false
}
