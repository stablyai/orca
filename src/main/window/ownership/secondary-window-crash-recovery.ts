import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from '../activation/foreground-activation-policy'
import {
  isFullAppWindowKind,
  appWindowByKey,
  fullAppWindows,
  isAppWindowRendererCrashed,
  type AppWindowEntry
} from '../app-window-registry'

/** Focus a live window, reload a crashed main window, or trigger crash recovery on a dead secondary. */
export function focusRegisteredDesktopWindow(
  windowKey: string,
  mode: 'focus' | 'show-inactive',
  onSecondaryRendererGone: (windowKey: string, webContentsId: number) => void
): boolean {
  const entry = appWindowByKey(windowKey)
  if (!entry) {
    return false
  }
  const win = entry.window
  if (isAppWindowRendererCrashed(entry)) {
    if (windowKey === MAIN_WINDOW_KEY) {
      try {
        win.webContents.reload()
      } catch {
        return false
      }
    } else {
      onSecondaryRendererGone(windowKey, entry.webContentsId)
      return false
    }
  }
  if (win.isMinimized() && mode === 'focus') {
    win.restore()
  }
  if (isBackgroundLaunch()) {
    // Stays hidden in windowless/background launches; maps inactive on explicit headful displays (e.g. CI Xvfb).
    showWindowWithoutStealingFocus(win)
    return true
  }
  if (mode === 'focus') {
    win.show()
    win.focus()
  } else if (!win.isVisible() && !win.isMinimized()) {
    // An open window stays where it is: raising it could cover what the user is working in.
    win.showInactive()
  }
  return true
}

/** Watch secondary full windows for render-process-gone so dead renderers release claims promptly. */
export function createSecondaryWindowCrashWatcher(deps: {
  readonly isQuitting: () => boolean
  readonly bypassCloseKeys: ReadonlySet<string>
  readonly onSecondaryRendererGone: (windowKey: string, webContentsId: number) => void
}) {
  const { isQuitting, bypassCloseKeys, onSecondaryRendererGone } = deps
  const detachByWebContentsId = new Map<number, () => void>()

  const attach = (entry: AppWindowEntry): void => {
    if (
      !isFullAppWindowKind(entry.kind) ||
      entry.windowKey === MAIN_WINDOW_KEY ||
      detachByWebContentsId.has(entry.webContentsId)
    ) {
      return
    }
    const contents = entry.window.webContents
    if (!contents || typeof contents.on !== 'function') {
      return
    }
    const onProcessGone = (
      _event: Electron.Event,
      details?: Electron.RenderProcessGoneDetails
    ): void => {
      if (
        isQuitting() ||
        bypassCloseKeys.has(entry.windowKey) ||
        entry.window.isDestroyed() ||
        details?.reason === 'clean-exit'
      ) {
        return
      }
      onSecondaryRendererGone(entry.windowKey, entry.webContentsId)
    }
    contents.on('render-process-gone', onProcessGone)
    detachByWebContentsId.set(entry.webContentsId, () => {
      if (typeof contents.off === 'function') {
        contents.off('render-process-gone', onProcessGone)
      }
    })
  }

  const detach = (entry: AppWindowEntry): void => {
    const cleanup = detachByWebContentsId.get(entry.webContentsId)
    if (cleanup) {
      detachByWebContentsId.delete(entry.webContentsId)
      cleanup()
    }
  }

  for (const entry of fullAppWindows()) {
    attach(entry)
  }

  return {
    attach,
    detach,
    dispose: () => {
      for (const cleanup of detachByWebContentsId.values()) {
        cleanup()
      }
      detachByWebContentsId.clear()
    }
  }
}
