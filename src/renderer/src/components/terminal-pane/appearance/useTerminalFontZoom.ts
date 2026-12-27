import { useEffect } from 'react'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { dispatchZoomLevelChanged } from '@/app-shell/chrome/zoom-events'
import { subscribeTerminalZoom } from '@/app-shell/chrome/zoom-dispatch'
import { safeFit } from '@/lib/pane-manager/terminal-fit/pane-fit'
import { overridePendingPaneMetricOptions } from '@/lib/pane-manager/terminal-fit/pane-metric-options-deferral'
import { installTerminalWheelZoom } from './terminal-wheel-zoom'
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

    const getGlobalSize = (): number => settingsRef.current?.terminalFontSize ?? 14
    const getFontSize = (pane: ManagedPane): number =>
      getTerminalFontSizeOverride(pane.leafId) ?? getGlobalSize()
    const applyFontSize = (pane: ManagedPane, fontSize: number): void => {
      pane.terminal.options.fontSize = fontSize
      // Fold zoom into parked metrics before safeFit flushes them, or the captured font size overwrites it.
      overridePendingPaneMetricOptions(pane, { fontSize })
      safeFit(pane)
      dispatchZoomLevelChanged('terminal', Math.round((fontSize / getGlobalSize()) * 100))
    }
    const clampFontSize = (size: number): number =>
      Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, size))
    const setFontSize = (pane: ManagedPane, size: number): void => {
      setTerminalFontSizeOverride(pane.leafId, size)
      applyFontSize(pane, size)
    }

    const uninstallWheelZoom =
      containerRef.current && getShortcutPlatform() === 'darwin'
        ? installTerminalWheelZoom(containerRef.current, {
            getPanes: () => managerRef.current?.getPanes() ?? [],
            getFontSize,
            setFontSize,
            clampFontSize
          })
        : undefined

    const unsubscribe = subscribeTerminalZoom((direction) => {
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

      if (direction === 'reset') {
        clearTerminalFontSizeOverride(pane.leafId)
        applyFontSize(pane, getGlobalSize())
        return
      }
      const step = direction === 'in' ? FONT_SIZE_STEP : -FONT_SIZE_STEP
      setFontSize(pane, clampFontSize(getFontSize(pane) + step))
    })
    return () => {
      uninstallWheelZoom?.()
      unsubscribe()
    }
  }, [containerRef, isActive, managerRef, settingsRef])
}
