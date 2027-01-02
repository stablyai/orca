import type { BrowserWindow } from 'electron'
import { cloneWindowChromeUIState } from '#shared/ui-chrome/window-chrome-ui-state'
import {
  isFullAppWindowKind,
  type AppWindowEntry,
  type FullAppWindowKind
} from '../app-window-registry'
import type { WindowRect } from '../presentation/window-bounds-validation'
import type { WindowListMetadata } from './window-list-metadata'
import { displayForBounds } from './window-list-restore-plan'
import {
  isWindowInAnyFullScreen,
  onWindowSimpleFullScreenChanged
} from '../presentation/mac-notch-fullscreen'
import {
  minimumSizeForAppWindowKind,
  type PersistedWindowDisplay,
  type PersistedWindowRecord,
  type PlannedSecondaryRestoreWindow
} from './window-list-types'

export type TrackedWindowEntry = AppWindowEntry & { readonly kind: FullAppWindowKind }

export function isTrackedWindowListEntry(entry: AppWindowEntry): entry is TrackedWindowEntry {
  return (
    entry.trust === 'full' && entry.restore === 'window-list' && isFullAppWindowKind(entry.kind)
  )
}

export type TrackedWindowState = {
  readonly entry: TrackedWindowEntry
  bounds: WindowRect | null
  display: PersistedWindowDisplay | null
  maximized: boolean
  fullScreen: boolean
  closingRecord: PersistedWindowRecord | null
  disposeListeners: () => void
  clearBoundsTimer: () => void
  refreshLiveBounds: () => void
}

export function resolvePrimaryFullScreenDisplayId(
  primaryWindow: BrowserWindow,
  tracked: TrackedWindowState | undefined
): number | null {
  if (primaryWindow.isDestroyed()) {
    return null
  }
  const isFullScreen =
    safeReadWindowFlag(() => isWindowInAnyFullScreen(primaryWindow)) || tracked?.fullScreen === true
  if (!isFullScreen) {
    return null
  }
  return readDisplayOfWindow(primaryWindow)?.id ?? tracked?.display?.id ?? null
}

export function hasTrackedWindowKey(
  trackedWindows: Iterable<TrackedWindowState>,
  windowKey: string
): boolean {
  for (const tracked of trackedWindows) {
    if (tracked.entry.windowKey === windowKey) {
      return true
    }
  }
  return false
}

export function disposeTrackedWindowMap(
  trackedByWebContentsId: Map<number, TrackedWindowState>
): void {
  for (const tracked of trackedByWebContentsId.values()) {
    tracked.clearBoundsTimer()
    tracked.disposeListeners()
  }
  trackedByWebContentsId.clear()
}

function snapshotMainWindowRecord(tracked: TrackedWindowState): PersistedWindowRecord {
  return {
    windowKey: tracked.entry.windowKey,
    kind: 'main',
    bounds: tracked.bounds,
    display: tracked.display,
    ...(tracked.maximized ? { maximized: true } : {}),
    ...(tracked.fullScreen ? { fullScreen: true } : {})
  }
}

/** Capture a main window's last valid record before closing so closing with X preserves placement. */
export function buildClosedMainWindowRecord(tracked: TrackedWindowState): PersistedWindowRecord {
  return tracked.closingRecord ?? snapshotMainWindowRecord(tracked)
}

/** Build the deduplicated persisted record list from live tracked full windows. */
export function buildWindowListSnapshot(
  trackedWindows: Iterable<TrackedWindowState>,
  metadataByKey: ReadonlyMap<string, WindowListMetadata>,
  lastClosedMain?: PersistedWindowRecord | null
): PersistedWindowRecord[] {
  const byKey = new Map<string, PersistedWindowRecord>()
  for (const tracked of trackedWindows) {
    const { entry } = tracked
    if (entry.window.isDestroyed() || entry.window.webContents.isDestroyed()) {
      continue
    }
    const meta = metadataByKey.get(entry.windowKey)
    const persistedKind = entry.kind !== 'main' && meta?.kind ? meta.kind : entry.kind
    byKey.set(entry.windowKey, {
      windowKey: entry.windowKey,
      kind: persistedKind,
      bounds: tracked.bounds,
      display: tracked.display,
      ...(tracked.maximized ? { maximized: true } : {}),
      ...(tracked.fullScreen ? { fullScreen: true } : {}),
      ...(meta?.parentWindowKey !== undefined ? { parentWindowKey: meta.parentWindowKey } : {}),
      ...(meta?.hasPayload ? { payload: meta.payload } : {}),
      ...(entry.kind !== 'main' && meta?.ui && Object.keys(meta.ui).length > 0
        ? { ui: cloneWindowChromeUIState(meta.ui) }
        : {})
    })
  }
  const live = [...byKey.values()]
  return lastClosedMain && !byKey.has('main') ? [lastClosedMain, ...live] : live
}

export function safeReadWindowFlag(read: (() => boolean) | undefined): boolean {
  if (typeof read !== 'function') {
    return false
  }
  try {
    return read() === true
  } catch {
    return false
  }
}

export function readValidWindowBounds(
  window: BrowserWindow,
  kind: FullAppWindowKind
): WindowRect | null {
  if (window.isDestroyed()) {
    return null
  }
  const { minWidth, minHeight } = minimumSizeForAppWindowKind(kind)
  try {
    const raw =
      typeof window.getNormalBounds === 'function' ? window.getNormalBounds() : window.getBounds()
    if (
      Number.isFinite(raw.x) &&
      Number.isFinite(raw.y) &&
      Number.isFinite(raw.width) &&
      Number.isFinite(raw.height) &&
      raw.width >= minWidth &&
      raw.height >= minHeight
    ) {
      return { x: raw.x, y: raw.y, width: raw.width, height: raw.height }
    }
  } catch {
    return null
  }
  return null
}

export function readDisplayOfWindow(window: BrowserWindow): PersistedWindowDisplay | null {
  if (window.isDestroyed()) {
    return null
  }
  try {
    return displayForBounds(window.getBounds())
  } catch {
    return null
  }
}

/** Keep the offset and size, limited so a smaller display still holds the window. */
function moveBoundsToDisplay(
  bounds: WindowRect,
  from: WindowRect,
  to: WindowRect,
  kind: FullAppWindowKind
): WindowRect {
  // Restore drops bounds below the minimum size.
  const { minWidth, minHeight } = minimumSizeForAppWindowKind(kind)
  const width = Math.max(minWidth, Math.min(bounds.width, to.width))
  const height = Math.max(minHeight, Math.min(bounds.height, to.height))
  const limitOffset = (offset: number, room: number): number => Math.max(0, Math.min(offset, room))
  return {
    x: to.x + limitOffset(bounds.x - from.x, to.width - width),
    y: to.y + limitOffset(bounds.y - from.y, to.height - height),
    width,
    height
  }
}

/** Attach debounced bounds/state listeners for one live full window. */
export function createTrackedWindowState(options: {
  entry: TrackedWindowEntry
  seed?: PlannedSecondaryRestoreWindow
  saveDebounceMs: number
  isFrozen: () => boolean
  onPainted: (window: BrowserWindow) => void
  onChanged: () => void
}): TrackedWindowState {
  const { entry, seed, saveDebounceMs, isFrozen, onPainted, onChanged } = options
  const { window, kind } = entry
  const maximized = safeReadWindowFlag(() => window.isMaximized()) || seed?.maximized === true
  const fullScreen =
    safeReadWindowFlag(() => isWindowInAnyFullScreen(window)) || seed?.fullScreen === true
  const initialBounds =
    maximized || fullScreen
      ? (seed?.bounds ?? readValidWindowBounds(window, kind))
      : (readValidWindowBounds(window, kind) ?? seed?.bounds ?? null)
  const initialDisplay = initialBounds
    ? (displayForBounds(initialBounds) ?? seed?.display ?? null)
    : (seed?.display ?? null)

  if (safeReadWindowFlag(() => window.isVisible())) {
    onPainted(window)
  }
  const markPainted = (): void => {
    onPainted(window)
  }
  window.once('ready-to-show', markPainted)

  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  const clearBoundsTimer = (): void => {
    if (boundsTimer) {
      clearTimeout(boundsTimer)
      boundsTimer = null
    }
  }

  const tracked: TrackedWindowState = {
    entry,
    bounds: initialBounds,
    display: initialDisplay,
    maximized,
    fullScreen,
    closingRecord: null,
    clearBoundsTimer,
    refreshLiveBounds: () => {
      if (
        window.isDestroyed() ||
        safeReadWindowFlag(() => window.isMinimized()) ||
        safeReadWindowFlag(() => isWindowInAnyFullScreen(window))
      ) {
        return
      }
      if (safeReadWindowFlag(() => window.isMaximized())) {
        followMaximizedDisplay()
        return
      }
      const bounds = readValidWindowBounds(window, kind)
      if (bounds) {
        saveNormalPlace(bounds)
      }
    },
    disposeListeners: () => {
      window.off('ready-to-show', markPainted)
      window.off('move', onBoundsChanged)
      window.off('resize', onBoundsChanged)
      window.off('maximize', onMaximize)
      window.off('unmaximize', onUnmaximize)
      window.off('enter-full-screen', onEnterFullScreen)
      window.off('leave-full-screen', onLeaveFullScreen)
      disposeSimpleFullScreenListener()
      window.off('close', onClose)
    }
  }

  // Kept apart from the saved place, so passing through a smaller display does not shrink the window.
  let normal = { bounds: initialBounds, display: initialDisplay }
  const saveNormalPlace = (bounds: WindowRect): void => {
    normal = { bounds, display: displayForBounds(bounds) ?? tracked.display }
    Object.assign(tracked, normal)
  }

  const onBoundsChanged = (): void => {
    if (isFrozen()) {
      return
    }
    clearBoundsTimer()
    boundsTimer = setTimeout(() => {
      boundsTimer = null
      if (isFrozen()) {
        return
      }
      const previous = tracked.bounds
      tracked.refreshLiveBounds()
      if (tracked.bounds !== previous) {
        onChanged()
      }
    }, saveDebounceMs)
    boundsTimer.unref?.()
  }

  const followMaximizedDisplay = (): void => {
    // A move debounced just before maximizing never lands; macOS getNormalBounds() can be stale here.
    const display = readDisplayOfWindow(window)
    if (
      normal.bounds &&
      normal.display?.bounds &&
      display?.bounds &&
      tracked.bounds &&
      // By position, so unplugging the saved display does not count as a move.
      display.id !== displayForBounds(tracked.bounds)?.id
    ) {
      tracked.bounds = moveBoundsToDisplay(
        normal.bounds,
        normal.display.bounds,
        display.bounds,
        kind
      )
      tracked.display = display
    }
  }

  const onMaximize = (): void => {
    if (isFrozen() || window.isDestroyed()) {
      return
    }
    tracked.maximized = true
    followMaximizedDisplay()
    onChanged()
  }

  const onUnmaximize = (): void => {
    if (
      isFrozen() ||
      window.isDestroyed() ||
      safeReadWindowFlag(() => isWindowInAnyFullScreen(window))
    ) {
      return
    }
    tracked.maximized = false
    const bounds = readValidWindowBounds(window, kind)
    if (bounds) {
      saveNormalPlace(bounds)
    }
    onChanged()
  }

  const onEnterFullScreen = (): void => {
    if (isFrozen() || window.isDestroyed()) {
      return
    }
    tracked.fullScreen = true
    tracked.display = readDisplayOfWindow(window) ?? tracked.display
    onChanged()
  }

  const onLeaveFullScreen = (): void => {
    if (isFrozen() || window.isDestroyed()) {
      return
    }
    tracked.fullScreen = false
    onChanged()
  }

  const onClose = (): void => {
    if (entry.kind !== 'main' || isFrozen() || window.isDestroyed()) {
      return
    }
    tracked.refreshLiveBounds()
    tracked.closingRecord = snapshotMainWindowRecord(tracked)
  }

  window.on('move', onBoundsChanged)
  window.on('resize', onBoundsChanged)
  window.on('maximize', onMaximize)
  window.on('unmaximize', onUnmaximize)
  window.on('enter-full-screen', onEnterFullScreen)
  window.on('leave-full-screen', onLeaveFullScreen)
  const disposeSimpleFullScreenListener = onWindowSimpleFullScreenChanged(window, (active) => {
    if (active) {
      onEnterFullScreen()
    } else {
      onLeaveFullScreen()
    }
  })
  window.on('close', onClose)

  return tracked
}
