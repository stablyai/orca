// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
  LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
  parseAnnotatePalettePosition,
  reloadAnnotatePalettePosition,
  setAnnotatePalettePosition
} from './annotate-palette-position-store'

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.removeItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)
  window.localStorage.removeItem(LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY)
  reloadAnnotatePalettePosition()
})

describe('annotate palette saved position', () => {
  it('reads back both axes', () => {
    expect(parseAnnotatePalettePosition(JSON.stringify({ x: 0.2, y: 0.9 }))).toEqual({
      x: 0.2,
      y: 0.9
    })
  })

  it('maps an earlier horizontal-only bare number to the bottom default, keeping x', () => {
    window.localStorage.setItem(LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY, '0.25')
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.25, y: 1 })
  })

  it('migrates a legacy saved top position (y=0) to bottom while keeping an intentional top save afterwards', () => {
    window.localStorage.setItem(
      LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
      JSON.stringify({ x: 0.3, y: 0 })
    )
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.3, y: 1 })

    // Explicitly moving the palette back to the top after migration is preserved.
    setAnnotatePalettePosition({ x: 0.3, y: 0 })
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.3, y: 0 })
  })

  it('keeps a legacy position that was already dragged away from the top', () => {
    window.localStorage.setItem(
      LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
      JSON.stringify({ x: 0.2, y: 0.6 })
    )
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.2, y: 0.6 })
  })

  it('prefers valid v2 over legacy, and repairs corrupted v2 from valid legacy', () => {
    window.localStorage.setItem(
      LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
      JSON.stringify({ x: 0.2, y: 0 })
    )
    window.localStorage.setItem(
      ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
      JSON.stringify({ x: 0.8, y: 0 })
    )
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.8, y: 0 })

    window.localStorage.setItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY, '{corrupt')
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.2, y: 1 })
    expect(window.localStorage.getItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)).toBe(
      JSON.stringify({ x: 0.2, y: 1 })
    )
  })

  it('persists v2 on an equal-value save when migration write previously threw', () => {
    window.localStorage.setItem(
      LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY,
      JSON.stringify({ x: 0.5, y: 0 })
    )
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.5, y: 1 })
    expect(window.localStorage.getItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)).toBeNull()

    setItemSpy.mockRestore()
    setAnnotatePalettePosition({ x: 0.5, y: 1 })
    expect(window.localStorage.getItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)).toBe(
      JSON.stringify({ x: 0.5, y: 1 })
    )

    // Also retries after persistedV2 was already true and a subsequent setAnnotatePalettePosition write throws.
    const throwSecond = vi.spyOn(window.localStorage, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded')
    })
    setAnnotatePalettePosition({ x: 0.3, y: 0.8 })
    expect(window.localStorage.getItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)).toBe(
      JSON.stringify({ x: 0.5, y: 1 })
    )
    throwSecond.mockRestore()
    setAnnotatePalettePosition({ x: 0.3, y: 0.8 })
    expect(window.localStorage.getItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)).toBe(
      JSON.stringify({ x: 0.3, y: 0.8 })
    )
  })

  it('falls back to bottom centre for missing, damaged or out-of-range values', () => {
    expect(parseAnnotatePalettePosition(null)).toEqual({ x: 0.5, y: 1 })
    expect(parseAnnotatePalettePosition('{not json')).toEqual({ x: 0.5, y: 1 })
    expect(parseAnnotatePalettePosition('{"x":"left"}')).toEqual({ x: 0.5, y: 1 })
    expect(parseAnnotatePalettePosition('{"x":-3,"y":7}')).toEqual({ x: 0, y: 1 })
    window.localStorage.setItem(LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY, '{bad')
    expect(reloadAnnotatePalettePosition()).toEqual({ x: 0.5, y: 1 })
  })
})
