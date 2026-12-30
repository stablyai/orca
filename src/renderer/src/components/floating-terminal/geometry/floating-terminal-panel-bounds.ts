import { isFiniteNumber } from '#shared/validation/finite-number'

export const DEFAULT_PANEL_WIDTH = 920
export const DEFAULT_PANEL_HEIGHT = 560
export const MIN_PANEL_WIDTH = 420
export const MIN_PANEL_HEIGHT = 280
export const MAXIMIZED_MARGIN = 12
export const MAXIMIZED_BOTTOM_GAP = 36
export const TITLEBAR_SAFE_TOP = 36
const DEFAULT_RIGHT_GAP = 24
const DEFAULT_BOTTOM_GAP = 84
const PANEL_EDGE_MARGIN = 8

export const FLOATING_TERMINAL_PANEL_BOUNDS_STORAGE_KEY = 'orca-floating-terminal-panel-bounds-v1'

export type FloatingTerminalPanelBounds = {
  left: number
  top: number
  width: number
  height: number
}

export type FloatingTerminalPanelAnchorX = 'left' | 'right'
export type FloatingTerminalPanelAnchorY = 'top' | 'bottom'

export type FloatingTerminalAnchoredPanelBounds = {
  anchorX: FloatingTerminalPanelAnchorX
  anchorY: FloatingTerminalPanelAnchorY
  offsetX: number
  offsetY: number
  width: number
  height: number
}

export type FloatingTerminalPanelCommittedBounds =
  | FloatingTerminalPanelBounds
  | FloatingTerminalAnchoredPanelBounds

export type FloatingTerminalPanelBoundsSource = 'default' | 'user'

function getViewport(): { width: number; height: number } {
  return {
    width: typeof window === 'undefined' ? 1200 : window.innerWidth,
    height: typeof window === 'undefined' ? 800 : window.innerHeight
  }
}

function isAnchorX(value: unknown): value is FloatingTerminalPanelAnchorX {
  return value === 'left' || value === 'right'
}

function isAnchorY(value: unknown): value is FloatingTerminalPanelAnchorY {
  return value === 'top' || value === 'bottom'
}

function clampValue(value: number, min: number, max: number): number {
  return Math.min(Math.max(min, value), max)
}

function getWindowStorage(): Storage | null {
  return typeof window !== 'undefined' && window.localStorage !== undefined
    ? window.localStorage
    : null
}

function isAnchoredPanelBounds(
  bounds: FloatingTerminalPanelCommittedBounds
): bounds is FloatingTerminalAnchoredPanelBounds {
  return 'anchorX' in bounds
}

export function getDefaultFloatingTerminalCommittedBounds(): FloatingTerminalAnchoredPanelBounds {
  return {
    anchorX: 'right',
    anchorY: 'bottom',
    offsetX: DEFAULT_RIGHT_GAP,
    offsetY: DEFAULT_BOTTOM_GAP,
    width: DEFAULT_PANEL_WIDTH,
    height: DEFAULT_PANEL_HEIGHT
  }
}

// A hidden or not-yet-sized window reports a ~0 viewport; keep the full minimum there so mounted terminals don't fit to 0x0.
function fitMinimum(min: number, available: number): number {
  return hasUsableFloatingTerminalPanelViewport() ? Math.min(min, Math.max(0, available)) : min
}

export function getDefaultFloatingTerminalBounds(): FloatingTerminalPanelBounds {
  const viewport = getViewport()
  // Leave the renderer titlebar and native window controls unobstructed.
  const safeTop = TITLEBAR_SAFE_TOP
  const width = Math.min(DEFAULT_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, viewport.width - 48))
  const height = Math.min(DEFAULT_PANEL_HEIGHT, Math.max(MIN_PANEL_HEIGHT, viewport.height - 96))
  const bounds = {
    left: Math.max(16, viewport.width - width - DEFAULT_RIGHT_GAP),
    top: Math.max(safeTop, viewport.height - height - DEFAULT_BOTTOM_GAP),
    width,
    height
  }
  return hasUsableFloatingTerminalPanelViewport() ? clampFloatingTerminalBounds(bounds) : bounds
}

export function clampFloatingTerminalBounds(
  bounds: FloatingTerminalPanelBounds
): FloatingTerminalPanelBounds {
  const viewport = getViewport()
  const safeTop = TITLEBAR_SAFE_TOP
  const availableWidth = viewport.width - PANEL_EDGE_MARGIN * 2
  const availableHeight = viewport.height - safeTop - PANEL_EDGE_MARGIN
  const minWidth = fitMinimum(MIN_PANEL_WIDTH, availableWidth)
  const minHeight = fitMinimum(MIN_PANEL_HEIGHT, availableHeight)
  const width = Math.max(minWidth, Math.min(bounds.width, Math.max(minWidth, availableWidth)))
  const height = Math.max(minHeight, Math.min(bounds.height, Math.max(minHeight, availableHeight)))
  const maxLeft = Math.max(PANEL_EDGE_MARGIN, viewport.width - width - PANEL_EDGE_MARGIN)
  const maxTop = Math.max(safeTop, viewport.height - height - PANEL_EDGE_MARGIN)
  return {
    left: clampValue(bounds.left, PANEL_EDGE_MARGIN, maxLeft),
    top: clampValue(bounds.top, safeTop, maxTop),
    width,
    height
  }
}

export function getMaximizedFloatingTerminalBounds(): FloatingTerminalPanelBounds {
  const viewport = getViewport()
  const top = TITLEBAR_SAFE_TOP
  const availableWidth = viewport.width - MAXIMIZED_MARGIN * 2
  const availableHeight = viewport.height - top - MAXIMIZED_BOTTOM_GAP
  return {
    left: MAXIMIZED_MARGIN,
    top,
    width: Math.max(fitMinimum(MIN_PANEL_WIDTH, availableWidth), availableWidth),
    height: Math.max(fitMinimum(MIN_PANEL_HEIGHT, availableHeight), availableHeight)
  }
}

export function hasUsableFloatingTerminalPanelViewport(): boolean {
  const viewport = getViewport()
  return (
    viewport.width > PANEL_EDGE_MARGIN * 2 &&
    viewport.height > TITLEBAR_SAFE_TOP + PANEL_EDGE_MARGIN
  )
}

export function canAnchorFloatingTerminalPanelBounds(): boolean {
  const viewport = getViewport()
  return (
    viewport.width >= MIN_PANEL_WIDTH + PANEL_EDGE_MARGIN * 2 &&
    viewport.height >= MIN_PANEL_HEIGHT + TITLEBAR_SAFE_TOP + PANEL_EDGE_MARGIN
  )
}

export function resolveFloatingTerminalPanelCommittedBounds(
  bounds: FloatingTerminalPanelCommittedBounds
): FloatingTerminalPanelBounds {
  if (!isAnchoredPanelBounds(bounds)) {
    return bounds
  }
  const viewport = getViewport()
  return {
    left:
      bounds.anchorX === 'left' ? bounds.offsetX : viewport.width - bounds.width - bounds.offsetX,
    top:
      bounds.anchorY === 'top' ? bounds.offsetY : viewport.height - bounds.height - bounds.offsetY,
    width: bounds.width,
    height: bounds.height
  }
}

export function anchorFloatingTerminalPanelBounds(
  bounds: FloatingTerminalPanelBounds
): FloatingTerminalAnchoredPanelBounds | null {
  if (!canAnchorFloatingTerminalPanelBounds()) {
    return null
  }
  const viewport = getViewport()
  const anchorX: FloatingTerminalPanelAnchorX =
    bounds.left + bounds.width / 2 <= viewport.width / 2 ? 'left' : 'right'
  const anchorY: FloatingTerminalPanelAnchorY =
    bounds.top + bounds.height / 2 <= viewport.height / 2 ? 'top' : 'bottom'
  return {
    anchorX,
    anchorY,
    offsetX: anchorX === 'left' ? bounds.left : viewport.width - bounds.left - bounds.width,
    offsetY: anchorY === 'top' ? bounds.top : viewport.height - bounds.top - bounds.height,
    width: bounds.width,
    height: bounds.height
  }
}

// A viewport-clamped axis was not changed by the user, so keep its saved size instead of persisting the shrunken one.
export function preserveClampedCommittedAxes(
  committed: FloatingTerminalPanelCommittedBounds,
  clamped: FloatingTerminalPanelBounds,
  anchored: FloatingTerminalAnchoredPanelBounds
): FloatingTerminalAnchoredPanelBounds {
  const reference = resolveFloatingTerminalPanelBounds(committed, 'user')
  const saved: FloatingTerminalAnchoredPanelBounds = isAnchoredPanelBounds(committed)
    ? committed
    : {
        anchorX: 'left',
        anchorY: 'top',
        offsetX: committed.left,
        offsetY: committed.top,
        width: committed.width,
        height: committed.height
      }
  const keepX = saved.width > reference.width && clamped.width === reference.width
  const keepY = saved.height > reference.height && clamped.height === reference.height
  return {
    anchorX: keepX ? saved.anchorX : anchored.anchorX,
    offsetX: keepX ? saved.offsetX : anchored.offsetX,
    width: keepX ? saved.width : anchored.width,
    anchorY: keepY ? saved.anchorY : anchored.anchorY,
    offsetY: keepY ? saved.offsetY : anchored.offsetY,
    height: keepY ? saved.height : anchored.height
  }
}

export function shouldReconcileFloatingTerminalPanelBounds(
  source: FloatingTerminalPanelBoundsSource
): boolean {
  return source === 'default' || hasUsableFloatingTerminalPanelViewport()
}

export function resolveFloatingTerminalPanelBounds(
  bounds: FloatingTerminalPanelCommittedBounds,
  source: FloatingTerminalPanelBoundsSource
): FloatingTerminalPanelBounds {
  if (source === 'default') {
    return getDefaultFloatingTerminalBounds()
  }
  return clampFloatingTerminalBounds(resolveFloatingTerminalPanelCommittedBounds(bounds))
}

export function parseFloatingTerminalPanelBounds(
  serialized: string | null
): FloatingTerminalPanelCommittedBounds | null {
  if (!serialized) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(serialized)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const record = parsed as Record<string, unknown>
    if (isFiniteNumber(record.width) && isFiniteNumber(record.height)) {
      if (
        isAnchorX(record.anchorX) &&
        isAnchorY(record.anchorY) &&
        isFiniteNumber(record.offsetX) &&
        isFiniteNumber(record.offsetY)
      ) {
        return {
          anchorX: record.anchorX,
          anchorY: record.anchorY,
          offsetX: record.offsetX,
          offsetY: record.offsetY,
          width: record.width,
          height: record.height
        }
      }
      if (isFiniteNumber(record.left) && isFiniteNumber(record.top)) {
        return {
          left: record.left,
          top: record.top,
          width: record.width,
          height: record.height
        }
      }
    }
    return null
  } catch {
    return null
  }
}

export function readPersistedFloatingTerminalPanelBounds(): FloatingTerminalPanelCommittedBounds | null {
  try {
    return parseFloatingTerminalPanelBounds(
      getWindowStorage()?.getItem(FLOATING_TERMINAL_PANEL_BOUNDS_STORAGE_KEY) ?? null
    )
  } catch {
    return null
  }
}

export function clearPersistedFloatingTerminalPanelBounds(): void {
  try {
    getWindowStorage()?.removeItem(FLOATING_TERMINAL_PANEL_BOUNDS_STORAGE_KEY)
  } catch {
    // localStorage may be unavailable; a mounted panel still resets for this session.
  }
}

export function persistFloatingTerminalPanelBounds(
  bounds: FloatingTerminalPanelCommittedBounds
): void {
  try {
    getWindowStorage()?.setItem(FLOATING_TERMINAL_PANEL_BOUNDS_STORAGE_KEY, JSON.stringify(bounds))
  } catch {
    // localStorage may be unavailable; the floating workspace remains session-local.
  }
}
