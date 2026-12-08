import type { BrowserWindowConstructorOptions, TitleBarOverlayOptions } from 'electron'

// Matches the renderer's 36 CSS px titlebar (--app-header-height) at 1x zoom.
export const TITLEBAR_CSS_HEIGHT = 36

type NativeTitleBarOptions = Pick<
  BrowserWindowConstructorOptions,
  'titleBarStyle' | 'titleBarOverlay' | 'frame'
>

/** Windows uses Electron's Window Controls Overlay so the native maximize button exposes Snap Layouts. */
export function usesNativeTitleBarOverlay(platform: NodeJS.Platform): boolean {
  return platform === 'win32'
}

/** Native WCO cannot read CSS variables; mirror the --card titlebar surface and --foreground from main.css. */
export function titleBarOverlayOptions(dark: boolean, zoomFactor: number): TitleBarOverlayOptions {
  return {
    color: dark ? '#171717' : '#ffffff',
    symbolColor: dark ? '#fafafa' : '#0a0a0a',
    height: Math.round(TITLEBAR_CSS_HEIGHT * zoomFactor)
  }
}

/** Creation-time chrome: macOS keeps inset traffic lights; Windows/Linux hide the OS titlebar so it does not double up. */
export function nativeTitleBarOptions(
  platform: NodeJS.Platform,
  dark: boolean
): NativeTitleBarOptions {
  if (platform === 'darwin') {
    return { titleBarStyle: 'hiddenInset' }
  }
  if (usesNativeTitleBarOverlay(platform)) {
    return { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlayOptions(dark, 1) }
  }
  // Linux ignores hidden titleBarStyle without an overlay; drop the frame so the renderer draws its own controls.
  return { frame: false }
}
