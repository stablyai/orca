import { useEffect } from 'react'
import { AppState } from 'react-native'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'

/** Runs `onReturn` each time the app comes back to the foreground, which an app page hears from the app. */
export function useAppReturn(onReturn: () => void): void {
  useEffect(() => {
    const computers = readPageComputers()
    if (computers === null) {
      const change = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          onReturn()
        }
      })
      return () => change.remove()
    }
    let seen = computers.facts().returns
    return computers.onFacts(({ returns }) => {
      if (returns !== seen) {
        seen = returns
        onReturn()
      }
    })
  }, [onReturn])
}
