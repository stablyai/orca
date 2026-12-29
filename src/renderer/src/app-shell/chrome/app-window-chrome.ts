import {
  isPairedWebClientWindow,
  canUseLinuxTilingWindowMode,
  resolveWindowControlsWidth,
  shouldRenderCustomWindowControls,
  shouldRenderDesktopWindowChrome
} from '@/app-shell/chrome/desktop-window-chrome'

export const isMac = navigator.userAgent.includes('Mac')
const isWindows = !isMac && navigator.userAgent.includes('Windows')
export const shortcutPlatform: NodeJS.Platform = isMac ? 'darwin' : isWindows ? 'win32' : 'linux'
// Custom chrome belongs to Windows/Linux desktops; paired browser tabs need no window controls.
const windowChrome = {
  platform: shortcutPlatform,
  isWebClient: isPairedWebClientWindow()
}
export const hasCustomTitleBar = shouldRenderDesktopWindowChrome(windowChrome)
export const hasCustomWindowControls = shouldRenderCustomWindowControls(windowChrome)
export const supportsLinuxTilingWindowMode = canUseLinuxTilingWindowMode(windowChrome)

// Offset surfaces by three 46px controls and their 36px titlebar.
export const WINDOW_CONTROLS_WIDTH = resolveWindowControlsWidth(windowChrome)
export const WINDOW_CONTROLS_HEIGHT = hasCustomTitleBar ? '36px' : '0px'

// A native overlay was fixed at window creation; tiling's close-only chrome applies to frameless windows only.
export function resolveTrailingWindowControlsWidth(
  nativeControls: { active: boolean; trailing: number },
  tilingWindowMode: boolean
): string {
  if (nativeControls.active) {
    return `${nativeControls.trailing}px`
  }
  return tilingWindowMode ? '46px' : WINDOW_CONTROLS_WIDTH
}

// Only macOS desktop windows need left-side traffic-light clearance.
export const hasMacTrafficLights = isMac && !isPairedWebClientWindow()
export const MAC_TRAFFIC_LIGHTS_WIDTH = hasMacTrafficLights ? '80px' : '0px'
