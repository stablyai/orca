import { app, powerMonitor, type BrowserWindow, type Event } from 'electron'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import {
  isBackgroundLaunch,
  isWindowlessLaunch,
  showWindowWithoutStealingFocus
} from '../activation/foreground-activation-policy'
import { applyMainWindowZoomFromUI, createInitialMainWindowReveal } from './main-window-saved-state'
import { MIN_HEIGHT, MIN_WIDTH } from './main-window-visual-lifecycle'

export type MainWindowStateLifecycle = {
  clearInitialRevealFallbackTimer: () => void
  dispose: () => void
  freezeBoundsOnQuit: (event?: Event) => void
  isWindowClosing: () => boolean
  resumeBoundsPersistence: () => void
}

// WindowServer surfaces windows ~50-165ms after unlock-screen; wait before retrying when Orca is already key.
const MAC_UNLOCK_FULLSCREEN_DELAY_MS = 500
// Hold back-to-back show/focus/unlock events in the same burst so a single toggleFullScreen: runs at a time.
const MAC_FULLSCREEN_ATTEMPT_COOLDOWN_MS = 500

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
    applyMainWindowZoomFromUI(mainWindow, nativeSettings)
  })

  // Electron 41/macOS reemits ready-to-show for webview creation; run initial maximize only once (#591).
  let handledInitialReadyToShow = false
  // Active while a macOS fullscreen restore waits for an unlocked, key window.
  let pendingFullScreenRestore: {
    dispose: () => void
    pause: () => void
    resume: () => void
  } | null = null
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
    initialReveal.start()
  }

  const applyInitialReveal = (restoreMaximized: boolean, restoreFullScreen: boolean): void => {
    // Keep headless E2E off screen; Playwright uses CDP.
    if (isWindowlessLaunch()) {
      return
    }
    if (revealInBackground) {
      // Maximizing a hidden window shows it active; Windows activates on any maximize, so it stays restored there.
      mainWindow.showInactive()
      if (restoreMaximized && process.platform !== 'win32') {
        mainWindow.maximize()
      }
    } else {
      if (restoreMaximized) {
        mainWindow.maximize()
      }
      showWindowWithoutStealingFocus(mainWindow)
    }
    // Fullscreen needs a shown window; after maximize so leaving it returns there. Background launches must not take a Space.
    if (restoreFullScreen && !isBackgroundLaunch() && !revealInBackground) {
      if (process.platform !== 'darwin') {
        mainWindow.setFullScreen(true)
      } else {
        // Electron has no JS API for pre-launch macOS screen lock and drops toggleFullScreen: silently while locked,
        // so keep retrying on show/focus/unlock-screen until enter-full-screen confirms entry.
        let active = true
        let unlockCheckPending = false
        let unlockTimer: ReturnType<typeof setTimeout> | null = null
        let lastAttemptAt = -Infinity
        const clearUnlockTimer = (): void => {
          if (unlockTimer) {
            clearTimeout(unlockTimer)
            unlockTimer = null
          }
        }
        const settleRestore = (): void => {
          if (!active) {
            return
          }
          active = false
          unlockCheckPending = false
          clearUnlockTimer()
          pendingFullScreenRestore = null
          powerMonitor.off('unlock-screen', handleUnlockScreen)
          if (!mainWindow.isDestroyed()) {
            mainWindow.off('show', tryRestoreFullScreen)
            mainWindow.off('focus', tryRestoreFullScreen)
            mainWindow.off('enter-full-screen', settleRestore)
            mainWindow.off('minimize', settleOnUserWindowAction)
            mainWindow.off('will-move', settleOnUserWindowAction)
            mainWindow.off('will-resize', settleOnUserWindowAction)
          }
        }
        const settleOnUserWindowAction = (): void => {
          if (
            !active ||
            windowClosing ||
            mainWindow.isFullScreen() ||
            Date.now() - lastAttemptAt < MAC_FULLSCREEN_ATTEMPT_COOLDOWN_MS
          ) {
            return
          }
          settleRestore()
        }
        const tryRestoreFullScreen = (): void => {
          if (!active || windowClosing || mainWindow.isDestroyed()) {
            return
          }
          if (mainWindow.isFullScreenable?.() === false) {
            settleRestore()
            return
          }
          // Wait for enter-full-screen to settle; avoid re-calling while already entering or in the same event burst.
          if (
            mainWindow.isFullScreen() ||
            !mainWindow.isFocused() ||
            Date.now() - lastAttemptAt < MAC_FULLSCREEN_ATTEMPT_COOLDOWN_MS
          ) {
            return
          }
          clearUnlockTimer()
          unlockCheckPending = false
          lastAttemptAt = Date.now()
          mainWindow.setFullScreen(true)
        }
        const scheduleUnlockCheck = (): void => {
          if (!active || windowClosing) {
            return
          }
          clearUnlockTimer()
          unlockTimer = setTimeout(() => {
            unlockTimer = null
            unlockCheckPending = false
            tryRestoreFullScreen()
          }, MAC_UNLOCK_FULLSCREEN_DELAY_MS)
          unlockTimer.unref?.()
        }
        const handleUnlockScreen = (): void => {
          unlockCheckPending = true
          scheduleUnlockCheck()
        }
        pendingFullScreenRestore = {
          dispose: settleRestore,
          pause: clearUnlockTimer,
          resume: () => {
            if (unlockCheckPending) {
              scheduleUnlockCheck()
            } else {
              tryRestoreFullScreen()
            }
          }
        }
        mainWindow.on('show', tryRestoreFullScreen)
        mainWindow.on('focus', tryRestoreFullScreen)
        powerMonitor.on('unlock-screen', handleUnlockScreen)
        // Any fullscreen entry, including the user's own, settles the restore so a later exit sticks.
        mainWindow.once('enter-full-screen', settleRestore)
        mainWindow.on('minimize', settleOnUserWindowAction)
        mainWindow.on('will-move', settleOnUserWindowAction)
        mainWindow.on('will-resize', settleOnUserWindowAction)
        tryRestoreFullScreen()
      }
    }
  }
  const initialReveal = createInitialMainWindowReveal(
    mainWindow,
    nativeSettings,
    savedMaximized,
    savedFullScreen,
    applyInitialReveal
  )
  mainWindow.on('ready-to-show', revealInitialWindow)
  if (revealOnDidFinishLoad === true) {
    mainWindow.webContents.on('did-finish-load', revealInitialWindow)
  }

  // Debounce bounds persistence during resize drags.
  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  // Teardown emits near-minimum bounds; freeze writes once closing to preserve remembered size.
  let windowClosing = false
  const saveBounds = (): void => {
    if (initialReveal.isPending()) {
      return
    }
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
    pendingFullScreenRestore?.pause()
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
    // A focus or unlock skipped during the cancelled quit won't repeat while the window stays key.
    pendingFullScreenRestore?.resume()
  }
  return {
    clearInitialRevealFallbackTimer,
    dispose: () => {
      initialReveal.dispose()
      app.removeListener('before-quit', freezeBoundsOnQuit)
      pendingFullScreenRestore?.dispose()
    },
    freezeBoundsOnQuit,
    isWindowClosing: () => windowClosing,
    resumeBoundsPersistence
  }
}
