import type { PtyTransport } from '../../pty-transport/pty-transport-types'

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

export function captureMountedLeafBinding(getTransport: () => PtyTransport | undefined) {
  const transport = getTransport()
  const ptyId = transport?.getPtyId() ?? null
  const incarnation = transport?.getPtyIncarnationId?.()
  const host = transport?.getExecutionHostId?.()
  return {
    ptyId,
    closeIfCurrent(stillSplit: () => boolean, close: () => void) {
      const current = getTransport()
      const sameRoute = () =>
        stillSplit() &&
        getTransport() === current &&
        (current?.getPtyId() ?? null) === ptyId &&
        current?.getExecutionHostId?.() === host
      if (!sameRoute()) {
        return
      }
      const active = current?.getPtyIncarnationId?.()
      if (active === incarnation && (current === transport || (ptyId && incarnation))) {
        close()
      } else if (ptyId && incarnation && current && !active) {
        // A detached IPC pane can reattach by ID alone. The same ID may now belong to a new process.
        void current.resolvePtyIncarnationId?.(incarnation).then(() => {
          if (sameRoute() && current.getPtyIncarnationId?.() === incarnation) {
            close()
          }
        })
      }
    }
  }
}
