import { useEffect } from 'react'
import { create } from 'zustand'

/** Fewer threads than this are easy to scan without groups. */
const MIN_THREADS = 3

export const useThreadsWorthGrouping = create<boolean>(() => false)

/** Told by the list, which alone knows whether it is folded and what its filters leave. */
export function useReportThreadsWorthGrouping(visible: boolean, openThreadCount: number): void {
  const worthGrouping = visible && openThreadCount >= MIN_THREADS
  useEffect(() => {
    if (!worthGrouping) {
      return
    }
    useThreadsWorthGrouping.setState(true)
    return () => useThreadsWorthGrouping.setState(false)
  }, [worthGrouping])
}
