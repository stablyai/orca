import { app, type BrowserWindow, type Event } from 'electron'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { uiZoomFactorFromLevel } from '../../../shared/app-lifecycle/windows/ui-zoom-level'
import {
  isBackgroundLaunch,
  isWindowlessLaunch,
  showWindowWithoutStealingFocus
} from '../activation/foreground-activation-policy'
import { MIN_HEIGHT, MIN_WIDTH, syncTrafficLightPosition } from './main-window-visual-lifecycle'

export type MainWindowStateLifecycle = {
  clearInitialRevealFallbackTimer: () => void
  dispose: () => void
  freezeBoundsOnQuit: (event?: Event) => void
  isWindowClosing: () => boolean
  resumeBoundsPersistence: () => void
}

export function installMainWindowStateLifecycle(args: {
  mainWindow: BrowserWindow
  revealOnDidFinishLoad: boolean
  revealInBackground?: boolean
  startMinimized?: boolean
  savedMaximized: boolean
  savedFullScreen: boolean
  nativeSettings: NativeSettingsProjection | null
}): MainWindowStateLifecycle {
  const {
    mainWindow,
    revealOnDidFinishLoad,
    revealInBackground = false,
    startMinimized = false,
    savedMaximized,
    savedFullScreen,
    nativeSettings
  } = args
  mainWindow.webContents.on('dom-ready', () => {
    const level = nativeSettings?.getUI().uiZoomLevel ?? 0
    mainWindow.webContents.setZoomLevel(level)
    // Native traffic lights do not scale with CSS zoom; align them with the titlebar on startup.
    if (process.platform === 'darwin') {
      syncTrafficLightPosition(mainWindow, uiZoomFactorFromLevel(level))
    }
  })

  // Electron 41/macOS reemits ready-to-show for webview creation; run initial maximize only once (#591).
  let handledInitialReadyToShow = false
  // Set while a macOS fullscreen restore waits for a focus that can take it.
  let pendingFullScreenRestore: (() => void) | null = null
  let initialRevealFallbackTimer: ReturnType<typeof setTimeout> | null =
    (process.platform === 'win32' && !startMinimized) || process.platform === 'linux'
      ? setTimeout(() => {
          // GPU failures can suppress ready-to-show forever on Windows/Linux; reveal the only window via fallback (#8421).
          initialRevealFallbackTimer = null
          revealInitialWindow()
        }, 10_000)
      : null
  initialRevealFallbackTimer?.unref?.()

  const clearInitialRevealFallbackTimer = (): void => {
    if (initialRevealFallbackTimer) {
      clearTimeout(initialRevealFallbackTimer)
      initialRevealFallbackTimer = null
    }
  }

  const revealInitialWindow = (): void => {
    if (mainWindow.isDestroyed()) {
      clearInitialRevealFallbackTimer()
      return
    }
    if (handledInitialReadyToShow) {
      return
    }
    handledInitialReadyToShow = true
    clearInitialRevealFallbackTimer()

    // Keep headless E2E off screen; Playwright uses CDP.
    if (isWindowlessLaunch()) {
      return
    }
    if (startMinimized) {
      // Windows/macOS keep the window hidden behind the tray/menu bar (and Dock); Linux has no tray so minimize to the taskbar.
      if (process.platform === 'linux') {
        mainWindow.showInactive()
        mainWindow.minimize()
      }
      return
    }
    if (revealInBackground) {
      // Maximizing a hidden window shows it active; Windows activates on any maximize, so it stays restored there.
      mainWindow.showInactive()
      if (savedMaximized && process.platform !== 'win32') {
        mainWindow.maximize()
      }
    } else {
      if (savedMaximized) {
        mainWindow.maximize()
      }
      showWindowWithoutStealingFocus(mainWindow)
    }
    // Fullscreen needs a shown window; after maximize so leaving it returns there. Background launches must not take a Space.
    if (savedFullScreen && !isBackgroundLaunch() && !revealInBackground) {
      // macOS drops the request while the window can't take focus (display asleep or locked at an update relaunch).
      if (process.platform !== 'darwin' || mainWindow.isFocused()) {
        mainWindow.setFullScreen(true)
      } else {
        // 'focus' can precede key status or land during a cancellable quit; keep waiting until a request can stick.
        const settleRestore = (): void => {
          pendingFullScreenRestore = null
          mainWindow.off('focus', restoreFullScreenOnFocus)
        }
        const restoreFullScreenOnFocus = (): void => {
          if (windowClosing || !mainWindow.isFocused() || mainWindow.isFullScreen()) {
            return
          }
          settleRestore()
          mainWindow.setFullScreen(true)
        }
        pendingFullScreenRestore = restoreFullScreenOnFocus
        mainWindow.on('focus', restoreFullScreenOnFocus)
        // Any fullscreen entry, including the user's own, settles the restore so a later exit sticks.
        mainWindow.once('enter-full-screen', settleRestore)
      }
    }
  }
  mainWindow.on('ready-to-show', revealInitialWindow)
  if (revealOnDidFinishLoad === true) {
    mainWindow.webContents.on('did-finish-load', revealInitialWindow)
  }

  // Debounce bounds persistence during resize drags.
  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  // Teardown emits near-minimum bounds; freeze writes once closing to preserve remembered size.
  let windowClosing = false
  const saveBounds = (): void => {
    if (boundsTimer) {
      clearTimeout(boundsTimer)
    }
    boundsTimer = setTimeout(() => {
      boundsTimer = null
      if (windowClosing || mainWindow.isDestroyed() || mainWindow.isFullScreen()) {
        return
      }
      // Persist maximized state and bounds atomically, including near-minimum rejection.
      const isMaximized = mainWindow.isMaximized()
      if (isMaximized) {
        void nativeSettings?.requestCoreWrite({ kind: 'ui', updates: { windowMaximized: true } })
        return
      }
      const bounds = mainWindow.getBounds()
      // Reject teardown's shrink-to-minimum bounds even after freeze races; default next launch (#1269).
      if (bounds.width <= MIN_WIDTH || bounds.height <= MIN_HEIGHT) {
        console.warn('[window] Skipping persist of near-minimum windowBounds:', bounds)
        void nativeSettings?.requestCoreWrite({ kind: 'ui', updates: { windowMaximized: false } })
        return
      }
      void nativeSettings?.requestCoreWrite({
        kind: 'ui',
        updates: { windowMaximized: false, windowBounds: bounds }
      })
    }, 500)
  }
  mainWindow.on('resize', saveBounds)
  mainWindow.on('move', saveBounds)

  // Updater removes close listeners; before-quit must also freeze bounds.
  const freezeBoundsOnQuit = (event?: Event): void => {
    if (event?.defaultPrevented) {
      return
    }
    windowClosing = true
    if (boundsTimer) {
      clearTimeout(boundsTimer)
      boundsTimer = null
    }
  }
  app.on('before-quit', freezeBoundsOnQuit)

  mainWindow.on('maximize', () => {
    if (windowClosing) {
      return
    }
    void nativeSettings?.requestCoreWrite({ kind: 'ui', updates: { windowMaximized: true } })
    mainWindow.webContents.send('window:maximize-changed', true)
  })
  mainWindow.on('unmaximize', () => {
    if (windowClosing) {
      return
    }
    mainWindow.webContents.send('window:maximize-changed', false)
    // macOS emits unmaximize when a launch-maximized window enters fullscreen; keep the pre-fullscreen state.
    if (mainWindow.isFullScreen()) {
      return
    }
    const bounds = mainWindow.getBounds()
    // Teardown unmaximize can emit minimum bounds; apply the same persistence guard.
    if (bounds.width <= MIN_WIDTH || bounds.height <= MIN_HEIGHT) {
      console.warn('[window] Skipping unmaximize-time persist of near-min bounds:', bounds)
      void nativeSettings?.requestCoreWrite({ kind: 'ui', updates: { windowMaximized: false } })
      return
    }
    void nativeSettings?.requestCoreWrite({
      kind: 'ui',
      updates: { windowMaximized: false, windowBounds: bounds }
    })
  })

  mainWindow.on('enter-full-screen', () => {
    if (!windowClosing) {
      void nativeSettings?.requestCoreWrite({ kind: 'ui', updates: { windowFullScreen: true } })
    }
    mainWindow.webContents.send('window:fullscreen-changed', true)
  })

  mainWindow.on('leave-full-screen', () => {
    if (!windowClosing) {
      void nativeSettings?.requestCoreWrite({ kind: 'ui', updates: { windowFullScreen: false } })
    }
    mainWindow.webContents.send('window:fullscreen-changed', false)
  })

  const resumeBoundsPersistence = (): void => {
    windowClosing = false
    // A focus skipped during the cancelled quit won't repeat while the window stays key.
    pendingFullScreenRestore?.()
  }
  return {
    clearInitialRevealFallbackTimer,
    dispose: () => app.removeListener('before-quit', freezeBoundsOnQuit),
    freezeBoundsOnQuit,
    isWindowClosing: () => windowClosing,
    resumeBoundsPersistence
  }
}
