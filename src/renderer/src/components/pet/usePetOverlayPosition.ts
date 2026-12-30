import { useState, useSyncExternalStore } from 'react'
import { addViewportSizeChangeListener } from '@/lib/window-activity/viewport-size-change-listener'
import { TITLEBAR_SAFE_TOP } from '../floating-terminal/geometry/floating-terminal-panel-bounds'

const POSITION_STORAGE_KEY = 'pet-overlay-position'
const LEGACY_POSITION_STORAGE_KEY = 'sidekick-overlay-position'

type Position = { x: number; y: number }

function clampPositionToViewport(
  pos: Position,
  size: number,
  viewport: { width: number; height: number }
): Position {
  const maxX = Math.max(0, viewport.width - size)
  const maxY = Math.max(0, viewport.height - size)
  const minY = Math.min(TITLEBAR_SAFE_TOP, maxY)
  return {
    x: Math.min(Math.max(0, pos.x), maxX),
    y: Math.min(Math.max(minY, pos.y), maxY)
  }
}

function loadStoredPosition(): Position | null {
  try {
    let raw = window.localStorage.getItem(POSITION_STORAGE_KEY)
    let migratedFromLegacy = false
    if (!raw) {
      raw = window.localStorage.getItem(LEGACY_POSITION_STORAGE_KEY)
      if (!raw) {
        return null
      }
      migratedFromLegacy = true
    }
    const parsed = JSON.parse(raw) as Partial<Position>
    if (typeof parsed.x !== 'number' || typeof parsed.y !== 'number') {
      return null
    }
    if (migratedFromLegacy) {
      try {
        window.localStorage.setItem(POSITION_STORAGE_KEY, raw)
      } catch {}
    }
    return { x: parsed.x, y: parsed.y }
  } catch {
    return null
  }
}

export function saveStoredPosition(position: Position): void {
  try {
    window.localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify(position))
  } catch {}
}

function defaultPosition(size: number): Position {
  // Matches previous bottom-4 right-16 (right: 4rem, bottom: 1rem).
  return { x: window.innerWidth - size - 64, y: window.innerHeight - size - 16 }
}

const readViewportWidth = (): number => window.innerWidth
const readViewportHeight = (): number => window.innerHeight

export type PetOverlayPosition = {
  // The user's drop point; viewport shrinks must not overwrite it so enlarging restores it.
  preferredPosition: Position
  // Where the pet renders: the preferred position clamped to the current viewport and size.
  position: Position
  moveTo: (next: Position) => void
}

export function usePetOverlayPosition(size: number): PetOverlayPosition {
  const [preferredPosition, setPreferredPosition] = useState<Position>(
    () => loadStoredPosition() ?? defaultPosition(size)
  )
  const width = useSyncExternalStore(addViewportSizeChangeListener, readViewportWidth)
  const height = useSyncExternalStore(addViewportSizeChangeListener, readViewportHeight)
  const position = clampPositionToViewport(preferredPosition, size, { width, height })
  const moveTo = (next: Position): void => {
    setPreferredPosition(clampPositionToViewport(next, size, { width, height }))
  }
  return { preferredPosition, position, moveTo }
}
