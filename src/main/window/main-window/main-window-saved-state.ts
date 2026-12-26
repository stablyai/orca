import type { BrowserWindow } from 'electron'
import {
  clampUIZoomLevel,
  setUIZoomLevelIfChanged,
  uiZoomFactorFromLevel
} from '../../../shared/app-lifecycle/windows/ui-zoom-level'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { rectHasVisibleAreaOnAnyDisplay } from '../presentation/window-bounds-validation'
import { MIN_HEIGHT, MIN_WIDTH, syncWindowChrome } from './main-window-visual-lifecycle'

export const INITIAL_WINDOW_STATE_WAIT_MS = 1_000

export function resolveSavedMainWindowState(ui: Readonly<PersistedUIState> | undefined) {
  const raw = ui?.windowBounds
  // Reject tiny/off-screen saved bounds so the titlebar stays reachable after display changes.
  const bounds =
    raw &&
    raw.width > MIN_WIDTH &&
    raw.height > MIN_HEIGHT &&
    rectHasVisibleAreaOnAnyDisplay(raw, MIN_WIDTH / 2, MIN_HEIGHT / 2)
      ? raw
      : undefined
  if (raw && !bounds) {
    console.warn('[window] Discarding persisted windowBounds, using defaultBounds:', raw)
  }
  return {
    bounds,
    maximized: ui?.windowMaximized ?? false,
    fullScreen: ui?.windowFullScreen ?? false
  }
}

export function applyMainWindowZoomFromUI(
  win: BrowserWindow,
  nativeSettings: NativeSettingsProjection | null
): void {
  if (win.isDestroyed() || win.webContents.isDestroyed?.() === true) {
    return
  }
  const level = clampUIZoomLevel(nativeSettings?.getUI().uiZoomLevel ?? 0)
  setUIZoomLevelIfChanged(win.webContents, level)
  syncWindowChrome(win, uiZoomFactorFromLevel(level))
}

/** Owns deferred backend-mode reveal wait and applies saved bounds/zoom before first show. */
export function createInitialMainWindowReveal(
  win: BrowserWindow,
  nativeSettings: NativeSettingsProjection | null,
  savedMaximized: boolean,
  savedFullScreen: boolean,
  reveal: (maximized: boolean, fullScreen: boolean) => void,
  timeoutMs = INITIAL_WINDOW_STATE_WAIT_MS
): { start(): void; isPending(): boolean; dispose(): void } {
  const abort = new AbortController()
  let pending = Boolean(nativeSettings?.waitForInitialUI)
  return {
    isPending: () => pending,
    dispose: () => abort.abort(),
    start: () => {
      if (!nativeSettings?.waitForInitialUI) {
        reveal(savedMaximized, savedFullScreen)
        pending = false
        return
      }
      void nativeSettings.waitForInitialUI(timeoutMs, abort.signal).then(() => {
        if (abort.signal.aborted || win.isDestroyed()) {
          return
        }
        const saved = resolveSavedMainWindowState(nativeSettings.getUI())
        if (saved.bounds) {
          win.setBounds(saved.bounds)
        }
        applyMainWindowZoomFromUI(win, nativeSettings)
        reveal(saved.maximized, saved.fullScreen)
        pending = false
      })
    }
  }
}
