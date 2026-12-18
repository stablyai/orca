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
    isCurrent: () => {
      const current = getTransport()
      // A reconnect may replace the transport. The same PTY ID can also refer to a new process.
      return (
        (current === transport || Boolean(ptyId && incarnation)) &&
        (current?.getPtyId() ?? null) === ptyId &&
        current?.getPtyIncarnationId?.() === incarnation &&
        current?.getExecutionHostId?.() === host
      )
    }
  }
}
