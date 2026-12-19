import { createContext, useContext } from 'react'
import { HOST_SIDEBAR_MIN_WIDTH } from '../storage/preferences'
import { SIDEBAR_PEEK } from '../session/tabs/use-mobile-session-sidebar'

// Expose Show sidebar only while the wide layout hides its sidebar, or a narrow page can overlay it; the hidden sidebar’s own toggle is unreachable. Detail pages beside a native sidebar leave this null.
export const HostSidebarRevealContext = createContext<(() => void) | null>(null)

export function useHostSidebarReveal(): (() => void) | null {
  return useContext(HostSidebarRevealContext)
}

/** How much of a narrow window the overlaid host list takes. */
export const HOST_SIDEBAR_OVERLAY_WIDTH_FRACTION = 0.5

// Never narrower than a usable list, and always leave the session's tap-to-close strip showing.
export function hostSidebarOverlayWidth(windowWidth: number): number {
  return Math.round(
    Math.min(
      windowWidth - SIDEBAR_PEEK,
      Math.max(HOST_SIDEBAR_MIN_WIDTH, windowWidth * HOST_SIDEBAR_OVERLAY_WIDTH_FRACTION)
    )
  )
}
