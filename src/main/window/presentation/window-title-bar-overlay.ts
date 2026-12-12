import type { BrowserWindowConstructorOptions, TitleBarOverlayOptions } from 'electron'
import type { TitleBarOverlayColors } from '../../../shared/app-lifecycle/windows/title-bar-overlay-colors'

export type { TitleBarOverlayColors }

// Matches the renderer's 36 CSS px titlebar (--app-header-height) at 1x zoom.
export const TITLEBAR_CSS_HEIGHT = 36

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

function validHexColor(value: unknown): string | undefined {
  return typeof value === 'string' && HEX_COLOR_PATTERN.test(value) ? value : undefined
}

type NativeTitleBarOptions = Pick<
  BrowserWindowConstructorOptions,
  'titleBarStyle' | 'titleBarOverlay' | 'frame'
>

/**
 * Windows uses Electron's Window Controls Overlay so the native maximize button exposes Snap Layouts.
 * Linux uses it so the buttons follow the desktop's configured layout and side; tiling mode keeps its close-only renderer control.
 */
export function usesNativeTitleBarOverlay(
  platform: NodeJS.Platform,
  linuxTilingWindowMode: boolean
): boolean {
  return platform === 'win32' || (platform === 'linux' && !linuxTilingWindowMode)
}

/** Native WCO cannot read CSS variables; use the renderer's painted hex colors when valid, else built-in frame defaults. */
export function titleBarOverlayOptions(
  dark: boolean,
  zoomFactor: number,
  colors?: TitleBarOverlayColors
): TitleBarOverlayOptions {
  return {
    color: validHexColor(colors?.color) ?? (dark ? '#2a2a2a' : '#f5f5f5'),
    symbolColor: validHexColor(colors?.symbolColor) ?? (dark ? '#f0f0f0' : '#0a0a0a'),
    // Leave the bottom 1px uncovered so the header's border-b hairline stays continuous under the controls.
    height: Math.max(1, Math.round(TITLEBAR_CSS_HEIGHT * zoomFactor) - 1)
  }
}

/** Creation-time chrome: macOS keeps inset traffic lights; Windows/Linux hide the OS titlebar so it does not double up. */
export function nativeTitleBarOptions(
  platform: NodeJS.Platform,
  dark: boolean,
  linuxTilingWindowMode: boolean
): NativeTitleBarOptions {
  if (platform === 'darwin') {
    return { titleBarStyle: 'hiddenInset' }
  }
  if (usesNativeTitleBarOverlay(platform, linuxTilingWindowMode)) {
    return { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlayOptions(dark, 1) }
  }
  // Linux tiling mode: hidden titleBarStyle needs an overlay, so drop the frame and let the renderer draw close.
  return { frame: false }
}
