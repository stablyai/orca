import { app, type BrowserWindow, type Event } from 'electron'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import {
  clampUIZoomLevel,
  setUIZoomLevelIfChanged,
  uiZoomFactorFromLevel
} from '#shared/app-lifecycle/windows/ui-zoom-level'
import {
  isBackgroundLaunch,
  isWindowlessLaunch,
  showWindowWithoutStealingFocus
} from '../activation/foreground-activation-policy'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import { displayForBounds } from '../window-list/window-list-restore-plan'
import { restoreMacFullScreen, type MacFullScreenRestore } from './mac-full-screen-restore'
import {
  enterMacNotchFullScreen,
  isWindowInAnyFullScreen,
  onWindowSimpleFullScreenChanged,
  setMacNotchFullScreenEnabled
} from '../presentation/mac-notch-fullscreen'
import { MIN_HEIGHT, MIN_WIDTH, syncWindowChrome } from './main-window-visual-lifecycle'

export type MainWindowStateLifecycle = {
  clearInitialRevealFallbackTimer: () => void
  dispose: () => void
  freezeBoundsOnQuit: (event?: Event) => void
  isWindowClosing: () => boolean
  resumeBoundsPersistence: () => void
}

function installWindowBoundsPersistence(args: {
  mainWindow: BrowserWindow
  nativeSettings: NativeSettingsProjection | null
  isWindowClosing: () => boolean
}): { flushOnQuit: () => void } {
  const { mainWindow, nativeSettings, isWindowClosing } = args
  // Debounce bounds persistence during resize drags.
  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  const saveMaximized = (): void => {
    const saved = nativeSettings?.getUI().windowBounds
    const bounds = appWindowList.readNormalBounds(mainWindow)
    // On the same display the saved bounds are still right.
    const moved = bounds && (!saved || displayForBounds(bounds)?.id !== displayForBounds(saved)?.id)
    void nativeSettings?.requestCoreWrite({
      kind: 'ui',
      updates: { windowMaximized: true, ...(moved ? { windowBounds: bounds } : {}) }
    })
  }
  const saveBounds = (): void => {
    if (boundsTimer) {
      clearTimeout(boundsTimer)
    }
    boundsTimer = setTimeout(() => {
      boundsTimer = null
      if (isWindowClosing() || mainWindow.isDestroyed() || isWindowInAnyFullScreen(mainWindow)) {
        return
      }
      // Persist maximized state and bounds atomically, including near-minimum rejection.
      const isMaximized = mainWindow.isMaximized()
      if (isMaximized) {
        saveMaximized()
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
  mainWindow.on('maximize', () => {
    if (isWindowClosing()) {
      return
    }
    saveMaximized()
    mainWindow.webContents.send('window:maximize-changed', true)
  })
  mainWindow.on('unmaximize', () => {
    if (isWindowClosing()) {
      return
    }
    mainWindow.webContents.send('window:maximize-changed', false)
    // macOS emits unmaximize when a launch-maximized window enters fullscreen; keep the pre-fullscreen state.
    if (isWindowInAnyFullScreen(mainWindow)) {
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
  return {
    flushOnQuit: () => {
      if (boundsTimer) {
        clearTimeout(boundsTimer)
        boundsTimer = null
        // Quitting right after moving a maximized window must not lose its new display.
        if (
          !mainWindow.isDestroyed() &&
          mainWindow.isMaximized() &&
          !isWindowInAnyFullScreen(mainWindow)
        ) {
          saveMaximized()
        }
      }
    }
  }
}

export function installMainWindowStateLifecycle(args: {
  mainWindow: BrowserWindow
  revealOnDidFinishLoad: boolean
  revealInBackground?: boolean
  savedMaximized: boolean
  savedFullScreen: boolean
  nativeSettings: NativeSettingsProjection | null
}): MainWindowStateLifecycle {
  const {
    mainWindow,
    revealOnDidFinishLoad,
    revealInBackground = false,
    savedMaximized,
    savedFullScreen,
    nativeSettings
  } = args
  mainWindow.webContents.on('dom-ready', () => {
    const level = clampUIZoomLevel(nativeSettings?.getUI().uiZoomLevel ?? 0)
    setUIZoomLevelIfChanged(mainWindow.webContents, level)
    // Native window controls do not scale with CSS zoom; align them with the titlebar on startup.
    syncWindowChrome(mainWindow, uiZoomFactorFromLevel(level))
  })

  // Electron 41/macOS reemits ready-to-show for webview creation; run initial maximize only once (#591).
  let handledInitialReadyToShow = false
  let fullScreenRestore: MacFullScreenRestore | null = null
  let initialRevealFallbackTimer: ReturnType<typeof setTimeout> | null =
    process.platform === 'win32' || process.platform === 'linux'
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
      if (process.platform !== 'darwin') {
        mainWindow.setFullScreen(true)
      } else if (nativeSettings?.getSettings().macosNotchFullScreen === true) {
        setMacNotchFullScreenEnabled(true)
        void enterMacNotchFullScreen(mainWindow).then((result) => {
          if (
            result === 'fallback-native' &&
            !windowClosing &&
            !mainWindow.isDestroyed() &&
            !isWindowInAnyFullScreen(mainWindow)
          ) {
            // Arm without an immediate resume so the fallback's setFullScreen(true) settles first.
            fullScreenRestore = restoreMacFullScreen(mainWindow, () => windowClosing)
          }
        })
      } else {
        fullScreenRestore = restoreMacFullScreen(mainWindow, () => windowClosing)
        fullScreenRestore.resume()
      }
    }
  }
  mainWindow.on('ready-to-show', revealInitialWindow)
  if (revealOnDidFinishLoad === true) {
    mainWindow.webContents.on('did-finish-load', revealInitialWindow)
  }

  // Teardown emits near-minimum bounds; freeze writes once closing to preserve remembered size.
  let windowClosing = false
  const boundsPersistence = installWindowBoundsPersistence({
    mainWindow,
    nativeSettings,
    isWindowClosing: () => windowClosing
  })

  // Updater removes close listeners; before-quit must also freeze bounds.
  const freezeBoundsOnQuit = (event?: Event): void => {
    if (event?.defaultPrevented) {
      return
    }
    windowClosing = true
    fullScreenRestore?.pause()
    boundsPersistence.flushOnQuit()
  }
  app.on('before-quit', freezeBoundsOnQuit)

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

  const disposeSimpleFullScreenListener = onWindowSimpleFullScreenChanged(
    mainWindow,
    (isFullScreen) => {
      if (isFullScreen) {
        // Confirmed simple-fullscreen entry settles any pending native fallback restore.
        fullScreenRestore?.dispose()
      }
      if (!windowClosing) {
        void nativeSettings?.requestCoreWrite({
          kind: 'ui',
          updates: { windowFullScreen: isFullScreen }
        })
      }
    }
  )

  const resumeBoundsPersistence = (): void => {
    windowClosing = false
    // A focus or unlock skipped during the cancelled quit won't repeat while the window stays key.
    fullScreenRestore?.resume()
  }
  return {
    clearInitialRevealFallbackTimer,
    dispose: () => {
      app.removeListener('before-quit', freezeBoundsOnQuit)
      disposeSimpleFullScreenListener()
      fullScreenRestore?.dispose()
    },
    freezeBoundsOnQuit,
    isWindowClosing: () => windowClosing,
    resumeBoundsPersistence
  }
}
