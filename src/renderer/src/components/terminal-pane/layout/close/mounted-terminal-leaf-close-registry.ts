export type CanCloseTerminalLeaf = (worktreeId: string, ptyId: string | null) => boolean
type CloseLeaf = (leafId: string, canClose: CanCloseTerminalLeaf) => boolean

const mountedLeafClosersByTabId = new Map<string, CloseLeaf>()

/** Registers a mounted TerminalPane's direct leaf closer so callers can close one split pane without tearing down its siblings. */
export function registerMountedTerminalLeafCloser(tabId: string, closeLeaf: CloseLeaf): () => void {
  mountedLeafClosersByTabId.set(tabId, closeLeaf)
  return () => {
    if (mountedLeafClosersByTabId.get(tabId) === closeLeaf) {
      mountedLeafClosersByTabId.delete(tabId)
    }
  }
}

/** Only an unmounted tab (undefined) may fall back to the parked layout. */
export function closeMountedTerminalLeaf(
  tabId: string,
  leafId: string,
  canClose: CanCloseTerminalLeaf
): boolean | undefined {
  return mountedLeafClosersByTabId.get(tabId)?.(leafId, canClose)
}
