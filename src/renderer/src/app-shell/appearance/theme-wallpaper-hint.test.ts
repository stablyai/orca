import { describe, expect, it } from 'vitest'
import {
  markWallpaperHintShown,
  readWallpaperHintShown,
  themeHasWallpaper,
  themeSelectionApplied,
  wallpaperBlockers,
  WALLPAPER_HINT_STORAGE_KEY,
  type ThemeSelection
} from './theme-wallpaper-hint'

function memoryStorage(initial: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    }
  }
}

describe('wallpaperBlockers', () => {
  const base = {
    hasWallpaper: true,
    backgroundOpacity: 1,
    reduceVisualEffects: false,
    prefersReducedTransparency: false
  }

  it('skips color-only themes and terminal palettes', () => {
    expect(wallpaperBlockers({ ...base, hasWallpaper: false })).toBeNull()
  })

  it('reports opacity when the background is fully opaque', () => {
    expect(wallpaperBlockers(base)).toEqual({ opacity: true, effects: false })
    expect(wallpaperBlockers({ ...base, backgroundOpacity: undefined })).toEqual({
      opacity: true,
      effects: false
    })
  })

  it('reports nothing once the background is translucent and effects are allowed', () => {
    expect(wallpaperBlockers({ ...base, backgroundOpacity: 0.65 })).toBeNull()
  })

  it('reports effects from the setting or the OS, with or without opaque opacity', () => {
    expect(wallpaperBlockers({ ...base, reduceVisualEffects: true })).toEqual({
      opacity: true,
      effects: true
    })
    expect(
      wallpaperBlockers({ ...base, backgroundOpacity: 0.65, reduceVisualEffects: true })
    ).toEqual({ opacity: false, effects: true })
    expect(wallpaperBlockers({ ...base, prefersReducedTransparency: true })).toEqual({
      opacity: true,
      effects: true
    })
  })
})

describe('wallpaper hint suppression', () => {
  it('is unshown until marked, then stays shown', () => {
    const storage = memoryStorage()
    expect(readWallpaperHintShown(storage)).toBe(false)
    markWallpaperHintShown(storage)
    expect(readWallpaperHintShown(storage)).toBe(true)
    expect(storage.getItem(WALLPAPER_HINT_STORAGE_KEY)).toBe('1')
  })

  it('treats unreadable storage as unshown and ignores write failures', () => {
    const broken: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('full')
      }
    }
    expect(readWallpaperHintShown(broken)).toBe(false)
    expect(() => markWallpaperHintShown(broken)).not.toThrow()
  })
})

describe('themeSelectionApplied', () => {
  const base: ThemeSelection = {
    theme: 'system',
    pluginAppThemeLight: 'plugin:light-a',
    pluginAppThemeDark: 'plugin:dark-b',
    dark: true
  }

  it('ignores an OS mode flip under theme system', () => {
    expect(themeSelectionApplied(base, { ...base, dark: false })).toBe(false)
  })

  it('ignores editing the slot the current mode does not paint', () => {
    const inDark: ThemeSelection = { ...base, theme: 'dark', dark: true }
    expect(
      themeSelectionApplied(inDark, { ...inDark, pluginAppThemeLight: 'plugin:light-c' })
    ).toBe(false)
    const inLight: ThemeSelection = { ...base, theme: 'light', dark: false }
    expect(
      themeSelectionApplied(inLight, { ...inLight, pluginAppThemeDark: 'plugin:dark-c' })
    ).toBe(false)
  })

  it('counts editing the active slot or switching the mode', () => {
    const inDark: ThemeSelection = { ...base, theme: 'dark', dark: true }
    expect(themeSelectionApplied(inDark, { ...inDark, pluginAppThemeDark: 'plugin:dark-c' })).toBe(
      true
    )
    expect(themeSelectionApplied(inDark, { ...inDark, theme: 'light' })).toBe(true)
    expect(themeSelectionApplied(base, { ...base, pluginAppThemeDark: 'plugin:dark-c' })).toBe(true)
  })
})

describe('themeHasWallpaper', () => {
  it('is true only for a registration carrying an image URL', () => {
    expect(themeHasWallpaper(undefined)).toBe(false)
    expect(themeHasWallpaper(null)).toBe(false)
    expect(themeHasWallpaper({ url: 'orca-plugin-image://x/images/dusk.webp' } as never)).toBe(true)
  })
})
