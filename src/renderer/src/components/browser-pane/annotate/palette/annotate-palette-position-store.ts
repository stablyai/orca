import { useSyncExternalStore } from 'react'

// One app-wide position: people slide the palette off their own site's header, which sits in the same place on every page.
export const ANNOTATE_PALETTE_POSITION_STORAGE_KEY = 'orca.browser.annotate-palette-position-v2'
export const LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY = 'orca.browser.annotate-palette-position'

/** Each axis is a 0–1 fraction of the palette's free travel in the page area. */
export type AnnotatePalettePosition = { x: number; y: number }

/** Bottom centre: where the palette first appears. */
export const DEFAULT_ANNOTATE_PALETTE_POSITION: AnnotatePalettePosition = { x: 0.5, y: 1 }

let cachedPosition: AnnotatePalettePosition | null = null
let persistedV2 = false
const listeners = new Set<() => void>()

function tryParseCoordinate(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : null
}

function clampUnit(value: unknown, fallback: number): number {
  return tryParseCoordinate(value) ?? fallback
}

function tryParseStoredPosition(raw: string | null): AnnotatePalettePosition | null {
  if (raw === null) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed === 'number') {
    const x = tryParseCoordinate(parsed)
    return x === null ? null : { x, y: DEFAULT_ANNOTATE_PALETTE_POSITION.y }
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const x = 'x' in parsed ? tryParseCoordinate(parsed.x) : null
  const y = 'y' in parsed ? tryParseCoordinate(parsed.y) : null
  if (x === null && y === null) {
    return null
  }
  return {
    x: x ?? DEFAULT_ANNOTATE_PALETTE_POSITION.x,
    y: y ?? DEFAULT_ANNOTATE_PALETTE_POSITION.y
  }
}

/** Parses a stored value; a bare number is the earlier horizontal-only position mapped to the bottom default. */
export function parseAnnotatePalettePosition(raw: string | null): AnnotatePalettePosition {
  return tryParseStoredPosition(raw) ?? DEFAULT_ANNOTATE_PALETTE_POSITION
}

/** Maps a pre-bottom saved top position (y=0 or bare horizontal number) to the bottom default, keeping x. */
export function migrateLegacyAnnotatePalettePosition(raw: string | null): AnnotatePalettePosition {
  const parsed = parseAnnotatePalettePosition(raw)
  return parsed.y === 0 ? { x: parsed.x, y: DEFAULT_ANNOTATE_PALETTE_POSITION.y } : parsed
}

function writeStoredPosition(position: AnnotatePalettePosition): boolean {
  try {
    window.localStorage.setItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY, JSON.stringify(position))
    persistedV2 = true
    return true
  } catch {
    // Storage write can fail in restricted environments; still return the position in memory.
    return false
  }
}

function readStoredPosition(): AnnotatePalettePosition {
  try {
    const raw = window.localStorage.getItem(ANNOTATE_PALETTE_POSITION_STORAGE_KEY)
    const parsedV2 = tryParseStoredPosition(raw)
    if (parsedV2 !== null) {
      persistedV2 = true
      return parsedV2
    }
    const legacyRaw = window.localStorage.getItem(LEGACY_ANNOTATE_PALETTE_POSITION_STORAGE_KEY)
    if (legacyRaw !== null) {
      const migrated = migrateLegacyAnnotatePalettePosition(legacyRaw)
      writeStoredPosition(migrated)
      return migrated
    }
    if (raw !== null) {
      writeStoredPosition(DEFAULT_ANNOTATE_PALETTE_POSITION)
    } else {
      persistedV2 = true
    }
    return DEFAULT_ANNOTATE_PALETTE_POSITION
  } catch {
    return DEFAULT_ANNOTATE_PALETTE_POSITION
  }
}

export function getAnnotatePalettePosition(): AnnotatePalettePosition {
  cachedPosition ??= readStoredPosition()
  return cachedPosition
}

/** Re-reads the stored position (including one-time legacy migration), notifying subscribers if it changed. */
export function reloadAnnotatePalettePosition(): AnnotatePalettePosition {
  const prev = cachedPosition
  cachedPosition = null
  persistedV2 = false
  const next = getAnnotatePalettePosition()
  if (!prev || prev.x !== next.x || prev.y !== next.y) {
    for (const listener of listeners) {
      listener()
    }
  }
  return next
}

export function setAnnotatePalettePosition(position: AnnotatePalettePosition): void {
  const next = {
    x: clampUnit(position.x, DEFAULT_ANNOTATE_PALETTE_POSITION.x),
    y: clampUnit(position.y, DEFAULT_ANNOTATE_PALETTE_POSITION.y)
  }
  const current = getAnnotatePalettePosition()
  const changed = next.x !== current.x || next.y !== current.y
  if (persistedV2 && !changed) {
    return
  }
  cachedPosition = next
  writeStoredPosition(next)
  if (changed) {
    for (const listener of listeners) {
      listener()
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The saved palette position (x 0.5 = centred, y 0 = top, y 1 = bottom). */
export function useAnnotatePalettePosition(): AnnotatePalettePosition {
  return useSyncExternalStore(subscribe, getAnnotatePalettePosition, getAnnotatePalettePosition)
}

function getPopupSide(): 'top' | 'bottom' {
  return getAnnotatePalettePosition().y >= 0.5 ? 'top' : 'bottom'
}

/** Palette tooltips and menus open toward the page's middle, so a low palette doesn't push them off the page. */
export function useAnnotatePalettePopupSide(): 'top' | 'bottom' {
  return useSyncExternalStore(subscribe, getPopupSide, getPopupSide)
}
