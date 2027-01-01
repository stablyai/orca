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

const MIN_FONT_SIZE = 8
const MAX_FONT_SIZE = 32
const FONT_SIZE_STEP = 1

type FontSizeSettingsRef = React.RefObject<{ terminalFontSize?: number } | null>

type FontZoomDeps = {
  isActive: boolean
  containerRef: React.RefObject<HTMLElement | null>
  managerRef: React.RefObject<PaneManager | null>
  settingsRef: FontSizeSettingsRef
}

function getGlobalFontSize(settingsRef: FontSizeSettingsRef): number {
  return settingsRef.current?.terminalFontSize ?? 14
}

function getPaneFontSize(pane: ManagedPane, settingsRef: FontSizeSettingsRef): number {
  return getTerminalFontSizeOverride(pane.leafId) ?? getGlobalFontSize(settingsRef)
}

function applyPaneFontSize(
  pane: ManagedPane,
  fontSize: number,
  settingsRef: FontSizeSettingsRef
): void {
  pane.terminal.options.fontSize = fontSize
  // Fold zoom into parked metrics before safeFit flushes them, or the captured font size overwrites it.
  overridePendingPaneMetricOptions(pane, { fontSize })
  safeFit(pane)
  dispatchZoomLevelChanged(
    'terminal',
    Math.round((fontSize / getGlobalFontSize(settingsRef)) * 100)
  )
}

function zoomPaneToFontSize(
  pane: ManagedPane,
  fontSize: number,
  settingsRef: FontSizeSettingsRef
): void {
  setTerminalFontSizeOverride(pane.leafId, fontSize)
  applyPaneFontSize(pane, fontSize, settingsRef)
}

export function useTerminalFontZoom({
  isActive,
  containerRef,
  managerRef,
  settingsRef
}: FontZoomDeps): void {
  // Not gated on isActive: the pane under the pointer may be in a split group without focus.
  useEffect(() => {
    const container = containerRef.current
    if (!container || getShortcutPlatform() !== 'darwin') {
      return
    }
    return installTerminalWheelZoom(container, {
      getPanes: () => managerRef.current?.getPanes() ?? [],
      getFontSize: (pane) => getPaneFontSize(pane, settingsRef),
      setFontSize: (pane, size) => zoomPaneToFontSize(pane, size, settingsRef),
      minFontSize: MIN_FONT_SIZE,
      maxFontSize: MAX_FONT_SIZE
    })
  }, [containerRef, managerRef, settingsRef])

  useEffect(() => {
    if (!isActive) {
      return
    }
    return subscribeTerminalZoom((direction) => {
      const container = containerRef.current
      if (!container || !getPaneOwnedActiveHelperTextarea(container, document.activeElement)) {
        return
      }
      const pane = managerRef.current?.getActivePane()
      if (!pane) {
        return
      }

      if (direction === 'reset') {
        clearTerminalFontSizeOverride(pane.leafId)
        applyPaneFontSize(pane, getGlobalFontSize(settingsRef), settingsRef)
        return
      }
      const currentSize = getPaneFontSize(pane, settingsRef)
      zoomPaneToFontSize(
        pane,
        direction === 'in'
          ? Math.min(MAX_FONT_SIZE, currentSize + FONT_SIZE_STEP)
          : Math.max(MIN_FONT_SIZE, currentSize - FONT_SIZE_STEP),
        settingsRef
      )
    })
  }, [containerRef, isActive, managerRef, settingsRef])
}
