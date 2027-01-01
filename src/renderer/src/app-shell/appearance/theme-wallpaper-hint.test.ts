import { describe, expect, it } from 'vitest'
import {
  markWallpaperHintShown,
  readWallpaperHintShown,
  themeHasWallpaper,
  wallpaperHiddenReason,
  WALLPAPER_HINT_STORAGE_KEY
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

describe('wallpaperHiddenReason', () => {
  const base = {
    hasWallpaper: true,
    backgroundOpacity: 1,
    reduceVisualEffects: false,
    prefersReducedTransparency: false
  }

  it('skips color-only themes and terminal palettes', () => {
    expect(wallpaperHiddenReason({ ...base, hasWallpaper: false })).toBeNull()
  })

  it('reports opacity when the background is fully opaque', () => {
    expect(wallpaperHiddenReason(base)).toBe('opacity')
    expect(wallpaperHiddenReason({ ...base, backgroundOpacity: undefined })).toBe('opacity')
  })

  it('reports nothing once the background is translucent and effects are on', () => {
    expect(wallpaperHiddenReason({ ...base, backgroundOpacity: 0.65 })).toBeNull()
  })

  it('reports effects first, since lowering opacity would not show the image', () => {
    expect(wallpaperHiddenReason({ ...base, reduceVisualEffects: true })).toBe('effects')
    expect(
      wallpaperHiddenReason({ ...base, backgroundOpacity: 0.65, reduceVisualEffects: true })
    ).toBe('effects')
    expect(wallpaperHiddenReason({ ...base, prefersReducedTransparency: true })).toBe('effects')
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

describe('themeHasWallpaper', () => {
  it('is true only for a registration carrying an image URL', () => {
    expect(themeHasWallpaper(undefined)).toBe(false)
    expect(themeHasWallpaper(null)).toBe(false)
    expect(
      themeHasWallpaper({ url: 'orca-plugin-image://x/images/dusk.webp' } as never)
    ).toBe(true)
  })
})
