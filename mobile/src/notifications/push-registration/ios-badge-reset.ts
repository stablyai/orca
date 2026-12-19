import { AppState, Platform } from 'react-native'
import { clearAppIconBadge } from './app-icon-badge'

// Opening or returning to the app resets the iOS icon badge so handled or stale counts clear.
export function startIosBadgeResetOnOpen(): () => void {
  if (Platform.OS !== 'ios') {
    return () => {}
  }
  if (AppState.currentState === 'active') {
    clearAppIconBadge()
  }
  const sub = AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      clearAppIconBadge()
    }
  })
  return () => sub.remove()
}
