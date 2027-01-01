import type { PluginThemeBackground } from '../../../../shared/plugins/artifacts/plugin-theme-background'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

/** Set once the one-time hint showed, so applying another wallpaper theme never repeats it. */
export const WALLPAPER_HINT_STORAGE_KEY = 'orca.themeWallpaperHintShown'
/** The lower opacity "Show wallpaper" previews; the user's own value is restored by Undo. */
export const WALLPAPER_PREVIEW_OPACITY = 0.65

/**
 * The settings that only change when the user picks a theme or a mode; following the system
 * (theme `system`) flips the painted mode without touching them, so an OS light/dark change
 * keeps this key equal and never counts as applying a theme.
 */
export function themeSelectionKey(
  settings: Pick<GlobalSettings, 'pluginAppThemeLight' | 'pluginAppThemeDark' | 'theme'>
): string {
  return `${settings.pluginAppThemeLight ?? ''}\u0000${settings.pluginAppThemeDark ?? ''}\u0000${settings.theme ?? ''}`
}

/** Which settings currently keep the applied theme's image off screen. */
export type WallpaperBlockers = { opacity: boolean; effects: boolean }

type HintStorage = Pick<Storage, 'getItem' | 'setItem'>

export function themeHasWallpaper(background: PluginThemeBackground | null | undefined): boolean {
  return Boolean(background?.url)
}

/**
 * What hides an applied theme's wallpaper right now, or null when it shows.
 * Mirrors `paintsBackground` in use-document-appearance: the image paints only below 1 opacity
 * and with neither the Reduce Visual Effects setting nor the OS asking for reduced effects, so
 * both blockers are reported — clearing only one can still leave the image hidden.
 */
export function wallpaperBlockers(args: {
  hasWallpaper: boolean
  backgroundOpacity: number | undefined
  reduceVisualEffects: boolean | undefined
  prefersReducedTransparency: boolean
}): WallpaperBlockers | null {
  if (!args.hasWallpaper) {
    return null
  }
  const effects = args.reduceVisualEffects === true || args.prefersReducedTransparency
  const opacity = (args.backgroundOpacity ?? 1) >= 1
  return effects || opacity ? { opacity, effects } : null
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
