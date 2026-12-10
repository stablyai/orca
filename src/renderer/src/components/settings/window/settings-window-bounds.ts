export type SettingsWindowBounds = { x: number; y: number; width: number; height: number }

export const SETTINGS_WINDOW_MIN_WIDTH = 560
export const SETTINGS_WINDOW_MIN_HEIGHT = 360
// Part of the title bar that must stay on screen so the window can always be dragged back.
const VISIBLE_GRAB = 120
const STORAGE_KEY = 'orca.settingsWindow.bounds'
const MAXIMIZED_KEY = 'orca.settingsWindow.maximized'

type Viewport = { width: number; height: number }

export function defaultSettingsWindowBounds(viewport: Viewport): SettingsWindowBounds {
  const width = Math.min(1000, Math.max(SETTINGS_WINDOW_MIN_WIDTH, viewport.width - 120))
  const height = Math.min(720, Math.max(SETTINGS_WINDOW_MIN_HEIGHT, viewport.height - 120))
  // Clamped: on a viewport smaller than the minimum size, centering alone would push the title bar off screen.
  return clampSettingsWindowBounds(
    {
      x: Math.round((viewport.width - width) / 2),
      y: Math.round((viewport.height - height) / 2),
      width,
      height
    },
    viewport
  )
}

export function clampSettingsWindowBounds(
  bounds: SettingsWindowBounds,
  viewport: Viewport
): SettingsWindowBounds {
  const width = Math.min(Math.max(bounds.width, SETTINGS_WINDOW_MIN_WIDTH), viewport.width)
  const height = Math.min(Math.max(bounds.height, SETTINGS_WINDOW_MIN_HEIGHT), viewport.height)
  const x = Math.min(Math.max(bounds.x, VISIBLE_GRAB - width), viewport.width - VISIBLE_GRAB)
  const y = Math.min(Math.max(bounds.y, 0), viewport.height - 32)
  return { x, y, width, height }
}

function isBounds(value: unknown): value is SettingsWindowBounds {
  if (!value || typeof value !== 'object') {
    return false
  }
  const v = value as Record<string, unknown>
  return ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(v[key]))
}

export function readSettingsWindowBounds(): SettingsWindowBounds | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return isBounds(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function writeSettingsWindowBounds(bounds: SettingsWindowBounds): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(bounds))
  } catch {
    // Storage may be unavailable; the window then keeps its bounds for this session only.
  }
}

export function readSettingsWindowMaximized(): boolean {
  try {
    return window.localStorage.getItem(MAXIMIZED_KEY) === 'true'
  } catch {
    return false
  }
}

export function writeSettingsWindowMaximized(maximized: boolean): void {
  try {
    window.localStorage.setItem(MAXIMIZED_KEY, String(maximized))
  } catch {
    // Storage may be unavailable; the choice then lasts for this session only.
  }
}
