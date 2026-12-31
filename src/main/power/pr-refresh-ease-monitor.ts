import { app, powerMonitor } from 'electron'
import { setPRRefreshDesktopState } from '../github/pull-requests/refresh/pr-refresh-ease'
import { readDesktopAwayState } from '../notifications/desktop-away-state'

export function readsHot(): boolean {
  if (process.platform !== 'darwin') {
    return false
  }
  const state = powerMonitor.getCurrentThermalState()
  return state === 'serious' || state === 'critical'
}

/** Slows timed PR refreshes while the desktop is idle, locked or overheating; the caller samples. */
export function startPRRefreshEaseMonitor(): { sample: () => void; stop: () => void } {
  const sample = (): void =>
    setPRRefreshDesktopState({ away: readDesktopAwayState(powerMonitor) === true, hot: readsHot() })
  // Focus and unlock mean the user is back, before the idle time read by the next sample says so.
  const onReturn = (): void => setPRRefreshDesktopState({ away: false, hot: readsHot() })
  app.on('browser-window-focus', onReturn)
  powerMonitor.on('unlock-screen', onReturn)
  return {
    sample,
    stop: () => {
      app.off('browser-window-focus', onReturn)
      powerMonitor.off('unlock-screen', onReturn)
    }
  }
}
