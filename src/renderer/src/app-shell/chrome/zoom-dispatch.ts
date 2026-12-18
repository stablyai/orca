import type { UIZoomDirection } from '../../../../shared/app-lifecycle/windows/ui-zoom-level'
import { isPointerOnWheelZoomOwner } from './wheel-zoom-owners'

type TerminalZoomListener = (direction: UIZoomDirection) => void

const listeners = new Set<TerminalZoomListener>()
let ipcUnsubscribe: (() => void) | null = null
let boundOnTerminalZoom: ((callback: TerminalZoomListener) => () => void) | null = null

/** Fan out a zoom command to every active zoom surface in this window (UI, editor, chat, terminal, controls). */
export function dispatchTerminalZoom(direction: UIZoomDirection): void {
  for (const listener of listeners) {
    listener(direction)
  }
}

/** Subscribe to both main-routed (`terminal:zoom` IPC) and renderer-local zoom commands for this window. */
export function subscribeTerminalZoom(listener: TerminalZoomListener): () => void {
  const onTerminalZoom = typeof window !== 'undefined' ? window.api?.ui?.onTerminalZoom : undefined
  if (onTerminalZoom && boundOnTerminalZoom !== onTerminalZoom) {
    ipcUnsubscribe?.()
    boundOnTerminalZoom = onTerminalZoom
    ipcUnsubscribe = onTerminalZoom((direction, source) => {
      // The region under the pointer already zoomed itself for this Ctrl+wheel.
      if (source === 'wheel' && isPointerOnWheelZoomOwner()) {
        return
      }
      dispatchTerminalZoom(direction)
    })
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
