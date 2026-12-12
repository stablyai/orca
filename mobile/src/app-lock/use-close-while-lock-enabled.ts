import { useEffect } from 'react'
import { AppState } from 'react-native'
import { isAppLockLocked } from './app-lock-state'
import { cachedAppLockPrefs } from './lock-prefs'

/**
 * A native modal draws above the lock overlay, so a sheet holding session content has to close
 * before the app backgrounds. Only while the lock is on: everyone else keeps the sheet they had.
 * Checked on mount and whenever the sheet becomes presented: a sheet that mounts after the
 * background event (the drawer closing first), or opens late, would otherwise miss it and stay
 * open over the lock.
 */
export function useCloseWhileLockEnabled(onClose: () => void, presented = true): void {
  useEffect(() => {
    if (!presented) {
      return
    }
    const lockPending = AppState.currentState !== 'active' && cachedAppLockPrefs()?.enabled === true
    if (isAppLockLocked() || lockPending) {
      onClose()
      return
    }
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && cachedAppLockPrefs()?.enabled === true) {
        onClose()
      }
    })
    return () => subscription.remove()
  }, [onClose, presented])
}
