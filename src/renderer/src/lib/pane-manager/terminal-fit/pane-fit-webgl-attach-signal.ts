import type { ManagedPane, ManagedPaneInternal } from '../pane-manager-types'

// Offer WebGL recovery on every successful fit without cycling pane-fit ↔ pane-webgl-renderer; the renderer registers here.
type PaneFitWebglAttachHook = (pane: ManagedPaneInternal) => void

let hook: PaneFitWebglAttachHook | null = null
const fitSucceededListeners = new Set<(pane: ManagedPane) => void>()

export function setPaneFitWebglAttachHook(next: PaneFitWebglAttachHook | null): void {
  hook = next
}

/** Subscribe to completed pane fits (resize, deferred metric flush, font load, DPR, WebGL). */
export function onPaneFitSucceeded(listener: (pane: ManagedPane) => void): () => void {
  fitSucceededListeners.add(listener)
  return () => {
    fitSucceededListeners.delete(listener)
  }
}

export function notifyPaneFitSucceeded(pane: ManagedPane): void {
  try {
    hook?.(pane as ManagedPaneInternal)
  } catch {
    /* ignore — a reattach failure must not fail the fit that triggered it */
  }
  for (const listener of fitSucceededListeners) {
    try {
      listener(pane)
    } catch {
      /* ignore — a fit observer failure must not break the fit that triggered it */
    }
  }
}
