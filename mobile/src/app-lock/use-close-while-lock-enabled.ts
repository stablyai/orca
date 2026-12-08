import { useEffect } from 'react'
import { AppState } from 'react-native'
import { cachedAppLockPrefs } from './lock-prefs'

/**
 * A native modal draws above the lock overlay, so a sheet holding session content has to close
 * before the app backgrounds. Only while the lock is on: everyone else keeps the sheet they had.
 */
export function useCloseWhileLockEnabled(onClose: () => void): void {
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && cachedAppLockPrefs()?.enabled === true) {
        onClose()
      }
    })
    return () => subscription.remove()
  }, [onClose])
}
