import { sidebarZoomRatio } from '../../../../shared/app-lifecycle/windows/sidebar-zoom-level'
import { isPairedWebClientWindow } from './desktop-window-chrome'

const SIDEBAR_ZOOM_RATIO_CSS_VAR = '--sidebar-zoom-ratio'
let publishedSidebarLevel: number | undefined

/** The web client renders at 100% whatever UI zoom it has saved. */
export function pageZoomLevel(uiZoomLevel = window.api?.ui?.getZoomLevel?.() ?? 0): number {
  return isPairedWebClientWindow() ? 0 : uiZoomLevel
}

/** Undefined clears the sidebar's own level, so it follows UI zoom again. */
export function publishSidebarZoom(level: number | undefined): void {
  publishedSidebarLevel = level
  republishSidebarZoom()
}

/** UI zoom changes republish too, so the sidebar never paints a frame at the old page zoom's ratio. */
export function republishSidebarZoom(): void {
  document.documentElement.style.setProperty(
    SIDEBAR_ZOOM_RATIO_CSS_VAR,
    String(sidebarZoomRatio(publishedSidebarLevel, pageZoomLevel()))
  )
}
