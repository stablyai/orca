import { useEffect, useState } from 'react'
import { AppState } from 'react-native'

/** `shown`, but false while the whole app is in the background. */
export function useAppInForeground(shown: boolean): boolean {
  const [away, setAway] = useState(() => AppState.currentState === 'background')
  useEffect(() => {
    const change = AppState.addEventListener('change', (state) => setAway(state === 'background'))
    return () => change.remove()
  }, [])
  return shown && !away
}
