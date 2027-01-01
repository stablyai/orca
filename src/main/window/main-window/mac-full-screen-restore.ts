import { powerMonitor, type BrowserWindow } from 'electron'

// WindowServer surfaces windows ~50-165ms after unlock-screen; wait before retrying when Orca is already key.
const MAC_UNLOCK_FULLSCREEN_DELAY_MS = 500
// Hold back-to-back show/focus/unlock events in the same burst so a single toggleFullScreen: runs at a time.
const MAC_FULLSCREEN_ATTEMPT_COOLDOWN_MS = 500

export type MacFullScreenRestore = {
  dispose: () => void
  /** Stops the wait after an unlock; `isWindowClosing` holds back everything else. */
  pause: () => void
  /** Tries at once, or again after the wait when an unlock was held back. */
  resume: () => void
}

/**
 * Brings a shown window back to full screen. Electron has no JS API for pre-launch macOS screen lock and
 * drops toggleFullScreen: silently while locked, so this keeps retrying on show/focus/unlock-screen until
 * enter-full-screen confirms entry, or the user minimizes, moves or resizes the window. The caller starts
 * the first attempt with `resume`, once it can also pause and dispose.
 */
export function restoreMacFullScreen(
  mainWindow: BrowserWindow,
  isWindowClosing: () => boolean
): MacFullScreenRestore {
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
      isWindowClosing() ||
      mainWindow.isFullScreen() ||
      Date.now() - lastAttemptAt < MAC_FULLSCREEN_ATTEMPT_COOLDOWN_MS
    ) {
      return
    }
    settleRestore()
  }
  const tryRestoreFullScreen = (): void => {
    if (!active || isWindowClosing() || mainWindow.isDestroyed()) {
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
    if (!active || isWindowClosing()) {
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
  mainWindow.on('show', tryRestoreFullScreen)
  mainWindow.on('focus', tryRestoreFullScreen)
  powerMonitor.on('unlock-screen', handleUnlockScreen)
  // Any fullscreen entry, including the user's own, settles the restore so a later exit sticks.
  mainWindow.once('enter-full-screen', settleRestore)
  mainWindow.on('minimize', settleOnUserWindowAction)
  mainWindow.on('will-move', settleOnUserWindowAction)
  mainWindow.on('will-resize', settleOnUserWindowAction)
  return {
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
}
