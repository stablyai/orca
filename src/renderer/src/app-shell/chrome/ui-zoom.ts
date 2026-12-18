import {
  setUIZoomLevelIfChanged,
  uiZoomFactorFromLevel
} from '../../../../shared/app-lifecycle/windows/ui-zoom-level'
import { syncRootCssNumber } from '../appearance/root-css-number'
import { isPairedWebClientWindow } from './desktop-window-chrome'
import { republishSidebarZoom } from './sidebar-zoom'

// Desktop Linux may use a Window Controls Overlay too; main ignores the sync for frameless windows.
const hasNativeWindowChrome = !isPairedWebClientWindow()

/** Mirror UI zoom for fixed-DIP CSS compensation, including main.css traffic-light padding. */
const UI_ZOOM_FACTOR_CSS_VAR = '--ui-zoom-factor'

/** Scale applied to this renderer's CSS pixels, or the persisted level in the web client. */
export function getUIZoomFactor(): number {
  return uiZoomFactorFromLevel(window.api?.ui?.getZoomLevel?.() ?? 0)
}

/** Convert window DIP to CSS pixels for exact native-sized boxes, such as emulated guest viewports. */
export function windowDipToCssPx(dip: number): number {
  return dip / getUIZoomFactor()
}

/** Update webFrame zoom, compensating CSS and native window controls together. */
export function applyUIZoom(level: number): void {
  setUIZoomLevelIfChanged(window.api.ui, level)
  const zoomFactor = uiZoomFactorFromLevel(level)
  syncRootCssNumber(UI_ZOOM_FACTOR_CSS_VAR, zoomFactor, 1)
  republishSidebarZoom()
  if (hasNativeWindowChrome) {
    window.api.ui.syncWindowChrome(zoomFactor)
  }
}

/** Main already aligns native chrome with the restored zoom on dom-ready. */
export function syncZoomCSSVar(): void {
  syncRootCssNumber(UI_ZOOM_FACTOR_CSS_VAR, getUIZoomFactor(), 1)
  republishSidebarZoom()
}
