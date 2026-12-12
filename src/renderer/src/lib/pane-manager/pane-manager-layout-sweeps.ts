import type { ManagedPaneInternal } from './pane-manager-types'
import type { PaneManagerHost } from './pane-manager-host'
import { refitPanesUnder } from './pane-layout/pane-tree-ops'
import { nudgePaneSplit, type PaneResizeDirection } from './pane-layout/pane-split-nudge'
import { equalizePaneSplitSizes } from './pane-layout/pane-tree-equalization'
import { fitRevealedPane } from './terminal-fit/pane-reveal-fit'

// Raw reveal fits can reflow transient DOM/WebGL metric differences and corrupt inline TUIs; use fitRevealedPane.
export function fitRevealedPanes(panes: Map<number, ManagedPaneInternal>): void {
  for (const pane of panes.values()) {
    fitRevealedPane(pane)
  }
}

export function refreshAllPaneTerminals(panes: Map<number, ManagedPaneInternal>): void {
  for (const pane of panes.values()) {
    try {
      if (pane.terminal.rows > 0) {
        pane.terminal.refresh(0, pane.terminal.rows - 1)
      }
    } catch {
      // Restore-all repaint is best-effort during mount/teardown.
    }
  }
}

export function equalizeManagedPaneSizes(
  panes: Map<number, ManagedPaneInternal>,
  root: HTMLElement,
  onLayoutChanged?: () => void
): void {
  if (panes.size < 2) {
    return
  }

  const changed = equalizePaneSplitSizes(
    root.firstElementChild instanceof HTMLElement ? root.firstElementChild : null
  )
  if (!changed) {
    return
  }

  onLayoutChanged?.()
}

/** One keyboard step of a divider drag: refit, persist, and commit ratios as a drag release does. */
export function resizeManagedActivePane(
  host: PaneManagerHost,
  direction: PaneResizeDirection
): void {
  const activePaneId = host.getActivePaneId()
  const pane = activePaneId === null ? undefined : host.panes.get(activePaneId)
  const moved = pane ? nudgePaneSplit(pane.container, direction) : null
  if (!moved) {
    return
  }
  for (const el of moved) {
    refitPanesUnder(el, host.panes)
  }
  host.options.onLayoutChanged?.()
  host.options.onDividerRatiosCommitted?.()
}
