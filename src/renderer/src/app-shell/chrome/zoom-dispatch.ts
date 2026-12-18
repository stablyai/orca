import type {
  UIZoomCommandSource,
  UIZoomDirection
} from '../../../../shared/app-lifecycle/windows/ui-zoom-level'

type TerminalZoomListener = (direction: UIZoomDirection, source?: UIZoomCommandSource) => void

const listeners = new Set<TerminalZoomListener>()
let ipcUnsubscribe: (() => void) | null = null
let boundOnTerminalZoom: ((callback: TerminalZoomListener) => () => void) | null = null

/** Fan out a zoom command to every active zoom surface in this window (UI, editor, chat, terminal, controls). */
export function dispatchTerminalZoom(
  direction: UIZoomDirection,
  source?: UIZoomCommandSource
): void {
  for (const listener of listeners) {
    listener(direction, source)
  }
}

/** Subscribe to both main-routed (`terminal:zoom` IPC) and renderer-local zoom commands for this window. */
export function subscribeTerminalZoom(listener: TerminalZoomListener): () => void {
  const onTerminalZoom = typeof window !== 'undefined' ? window.api?.ui?.onTerminalZoom : undefined
  if (onTerminalZoom && boundOnTerminalZoom !== onTerminalZoom) {
    ipcUnsubscribe?.()
    boundOnTerminalZoom = onTerminalZoom
    ipcUnsubscribe = onTerminalZoom(dispatchTerminalZoom)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      ipcUnsubscribe?.()
      ipcUnsubscribe = null
      boundOnTerminalZoom = null
    }
  }
}
