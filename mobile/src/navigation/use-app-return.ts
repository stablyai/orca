import { useEffect } from 'react'
import { AppState } from 'react-native'

/** Runs `onReturn` each time the app comes back to the foreground. */
export function useAppReturn(onReturn: () => void): void {
  useEffect(() => {
    const change = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        onReturn()
      }
    })
    return () => change.remove()
  }, [onReturn])
}
