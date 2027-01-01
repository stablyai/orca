import type { PluginThemeBackground } from '../../../../shared/plugins/artifacts/plugin-theme-background'

/** Set once the one-time hint showed, so applying another wallpaper theme never repeats it. */
export const WALLPAPER_HINT_STORAGE_KEY = 'orca.themeWallpaperHintShown'
/** The lower opacity "Show wallpaper" previews; the user's own value is restored by Undo. */
export const WALLPAPER_PREVIEW_OPACITY = 0.65

/** Why the applied theme's image is not on screen: the opaque background, or reduced effects. */
export type WallpaperHiddenReason = 'opacity' | 'effects'

type HintStorage = Pick<Storage, 'getItem' | 'setItem'>

export function themeHasWallpaper(background: PluginThemeBackground | null | undefined): boolean {
  return Boolean(background?.url)
}

/**
 * Why an applied theme's wallpaper stays hidden right now, or null when it shows.
 * Mirrors `paintsBackground` in use-document-appearance: the image paints only below 1 opacity
 * and with neither the setting nor the OS asking for reduced effects.
 */
export function wallpaperHiddenReason(args: {
  hasWallpaper: boolean
  backgroundOpacity: number | undefined
  reduceVisualEffects: boolean | undefined
  prefersReducedTransparency: boolean
}): WallpaperHiddenReason | null {
  if (!args.hasWallpaper) {
    return null
  }
  // Why effects first: lowering opacity would not show the image while effects are reduced.
  if (args.reduceVisualEffects === true || args.prefersReducedTransparency) {
    return 'effects'
  }
  if ((args.backgroundOpacity ?? 1) >= 1) {
    return 'opacity'
  }
  return null
}

export function readWallpaperHintShown(storage: HintStorage): boolean {
  try {
    return storage.getItem(WALLPAPER_HINT_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function markWallpaperHintShown(storage: HintStorage): void {
  try {
    storage.setItem(WALLPAPER_HINT_STORAGE_KEY, '1')
  } catch {
    // Storage can be unavailable or full; the hint then just may show again.
  }
}

/** The window's localStorage, or null where it cannot be read (sandboxed or privacy modes). */
export function wallpaperHintStorage(): HintStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
