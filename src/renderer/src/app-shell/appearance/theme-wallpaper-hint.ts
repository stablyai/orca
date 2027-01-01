import type { PluginThemeBackground } from '../../../../shared/plugins/artifacts/plugin-theme-background'

/** Set once the one-time hint showed, so applying another wallpaper theme never repeats it. */
export const WALLPAPER_HINT_STORAGE_KEY = 'orca.themeWallpaperHintShown'
/** The lower opacity "Show wallpaper" previews; the user's own value is restored by Undo. */
export const WALLPAPER_PREVIEW_OPACITY = 0.65

/** The theme-related settings and the mode actually painted from them. */
export type ThemeSelection = {
  theme: string | null
  pluginAppThemeLight: string | null
  pluginAppThemeDark: string | null
  dark: boolean
}

/**
 * Whether a settings change is the user applying the theme that is painted right now.
 * Only the active slot counts: editing the slot the current mode does not paint changes no
 * visible theme. An OS light/dark flip under theme `system` changes `dark` alone — the slots and
 * mode stay put — so it is not an apply either.
 */
export function themeSelectionApplied(prev: ThemeSelection, next: ThemeSelection): boolean {
  if (next.theme !== prev.theme) {
    return true
  }
  return next.dark
    ? next.pluginAppThemeDark !== prev.pluginAppThemeDark
    : next.pluginAppThemeLight !== prev.pluginAppThemeLight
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
