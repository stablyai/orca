import type { ManagedPane, ManagedPaneInternal } from '../pane-manager-types'
import { getFitOverrideForPty } from './mobile-fit-overrides'

// Measure xterm’s host, not the outer pane that ignores title/banner shrinkage; round pixels to reject subpixel resize jitter.
export function readFitClientSize(pane: ManagedPane): { width: number; height: number } | null {
  const element = (pane as ManagedPaneInternal).xtermContainer ?? pane.container
  const measure = element?.getBoundingClientRect
  if (typeof measure !== 'function') {
    return null
  }
  const rect = measure.call(element)
  return { width: Math.round(rect.width), height: Math.round(rect.height) }
}

export function recordPaneFit(
  pane: ManagedPaneInternal,
  usedWebgl: boolean,
  confirmed: boolean
): boolean {
  const size = readFitClientSize(pane)
  if (!size || size.width <= 0 || size.height <= 0) {
    return false
  }
  pane.lastFitClientSize = size
  const ptyId = pane.container.dataset.ptyId
  if (pane.webglReparentReattachPending || (!confirmed && ptyId && getFitOverrideForPty(ptyId))) {
    return false
  }
  // Speculative hidden fits must not overwrite the renderer or scale that sized the PTY.
  if (
    !confirmed &&
    pane.webglAttachmentDeferred &&
    (!ptyId || pane.lastFitUsedWebgl !== undefined)
  ) {
    return false
  }
  pane.lastFitUsedWebgl = usedWebgl
  return true
}
