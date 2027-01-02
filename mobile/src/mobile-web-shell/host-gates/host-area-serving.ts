import { createContext, useCallback, useContext } from 'react'
import { useFocusEffect } from 'expo-router'

export const HostAreaServingContext = createContext<(serving: boolean) => void>(() => {})

// Report only while focused so pushing or popping another screen returns area ownership to the host layout.
export function useReportedHostAreaServing(serving: boolean): void {
  const report = useContext(HostAreaServingContext)
  useFocusEffect(
    useCallback(() => {
      if (!serving) {
        return
      }
      report(true)
      return () => report(false)
    }, [report, serving])
  )
}

/** Tells the host layout that the page shows its list, with nothing of the page's own over it. */
export const HostListClearContext = createContext<(clear: boolean) => void>(() => {})

/** Mounted in the shell's `floating` slot, which a page with anything open empties. */
export function HostListClear(): null {
  const report = useContext(HostListClearContext)
  // Lists of several computers can be stacked: only the one in front counts.
  useFocusEffect(
    useCallback(() => {
      report(true)
      return () => report(false)
    }, [report])
  )
  return null
}
