import { useEffect } from 'react'
import {
  autoFitFontSizeFor,
  setTerminalAutoFitPaused
} from '@/lib/pane-manager/terminal-fit/terminal-auto-fit-font'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { dispatchZoomLevelChanged } from '@/app-shell/chrome/zoom-events'
import '@/lib/pane-manager/pane-layout/pane-tree-ops'
import { safeFit } from '@/lib/pane-manager/terminal-fit/pane-fit'
import { overridePendingPaneMetricOptions } from '@/lib/pane-manager/terminal-fit/pane-metric-options-deferral'
import { getPaneOwnedActiveHelperTextarea } from '../input/focus/regular-terminal-focus-ownership'
import {
  clearTerminalFontSizeOverride,
  getTerminalFontSizeOverride,
  setTerminalFontSizeOverride
} from './terminal-font-size-overrides'

type FontZoomDeps = {
  isActive: boolean
  containerRef: React.RefObject<HTMLElement | null>
  managerRef: React.RefObject<PaneManager | null>
  settingsRef: React.RefObject<{ terminalFontSize?: number } | null>
}

export function useTerminalFontZoom({
  isActive,
  containerRef,
  managerRef,
  settingsRef
}: FontZoomDeps): void {
  useEffect(() => {
    if (!isActive) {
      return
    }
    const MIN_FONT_SIZE = 8
    const MAX_FONT_SIZE = 32
    const FONT_SIZE_STEP = 1

    return window.api.ui.onTerminalZoom((direction) => {
      const container = containerRef.current
      if (!container || !getPaneOwnedActiveHelperTextarea(container, document.activeElement)) {
        return
      }
      const manager = managerRef.current
      if (!manager) {
        return
      }
      const pane = manager.getActivePane()
      if (!pane) {
        return
      }

      const globalSize = settingsRef.current?.terminalFontSize ?? 14
      // Step from the size on screen, which auto-fit may have shrunk below the user's size.
      const currentSize =
        getTerminalFontSizeOverride(pane.leafId) ?? pane.terminal.options.fontSize ?? globalSize

      let nextSize: number
      if (direction === 'reset') {
        nextSize = globalSize
        clearTerminalFontSizeOverride(pane.leafId)
        setTerminalAutoFitPaused(pane.terminal, false)
      } else {
        nextSize =
          direction === 'in'
            ? Math.min(MAX_FONT_SIZE, currentSize + FONT_SIZE_STEP)
            : // An auto-fitted size may already be below the zoom floor; zooming out never enlarges it.
              Math.max(Math.min(MIN_FONT_SIZE, currentSize), currentSize - FONT_SIZE_STEP)
        setTerminalFontSizeOverride(pane.leafId, nextSize)
        // A size the user picked for this pane stays as picked: auto-fit waits until Cmd+0.
        setTerminalAutoFitPaused(pane.terminal, true)
      }

      pane.terminal.options.fontSize = autoFitFontSizeFor(pane.terminal, nextSize)
      // Fold zoom into parked metrics before safeFit flushes them, or the captured font size overwrites it.
      overridePendingPaneMetricOptions(pane, { fontSize: nextSize })
      safeFit(pane)

      const percent = Math.round((nextSize / globalSize) * 100)
      dispatchZoomLevelChanged('terminal', percent)
    })
  }, [containerRef, isActive, managerRef, settingsRef])
}
