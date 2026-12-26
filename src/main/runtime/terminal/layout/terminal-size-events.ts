import { notifyRuntimeListeners } from '../../events/runtime-listener-delivery'
import type { TerminalResizeEvent } from './terminal-layout-state'
import { addListenerToMap } from './terminal-listener-map'

export type TerminalFitEvent = {
  mode: 'mobile-fit' | 'remote-desktop-fit' | 'desktop-fit'
  cols: number
  rows: number
}

/** Tells a terminal's viewers when its size changes, and when a client's fit starts or ends. */
export class TerminalSizeEvents {
  // Resized events carry a rising layout seq so a phone drops stale transitions.
  private readonly resizeListeners = new Map<string, Set<(event: TerminalResizeEvent) => void>>()
  private readonly fitListeners = new Map<string, Set<(event: TerminalFitEvent) => void>>()

  subscribeToResize(ptyId: string, listener: (event: TerminalResizeEvent) => void): () => void {
    return addListenerToMap(this.resizeListeners, ptyId, listener)
  }

  notifyResize(ptyId: string, event: TerminalResizeEvent): void {
    const listeners = this.resizeListeners.get(ptyId)
    if (!listeners) {
      return
    }
    notifyRuntimeListeners(listeners, (listener) => listener(event), 'pty-resize')
  }

  forgetResizeListeners(ptyId: string): void {
    this.resizeListeners.delete(ptyId)
  }

  subscribeToFit(ptyId: string, listener: (event: TerminalFitEvent) => void): () => void {
    return addListenerToMap(this.fitListeners, ptyId, listener)
  }

  notifyFit(ptyId: string, mode: TerminalFitEvent['mode'], cols: number, rows: number): void {
    const listeners = this.fitListeners.get(ptyId)
    if (!listeners) {
      return
    }
    notifyRuntimeListeners(listeners, (listener) => listener({ mode, cols, rows }), 'fit-override')
  }
}
