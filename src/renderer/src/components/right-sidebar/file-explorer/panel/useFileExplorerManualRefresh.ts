import { useCallback, useEffect, useRef, useState } from 'react'

const REFRESH_SPINNER_DELAY_MS = 200

export function useFileExplorerManualRefresh(
  refreshTree: (() => Promise<unknown>) | null,
  foldersLoading?: () => boolean
): {
  isRefreshing: boolean
  showRefreshSpinner: boolean
  handleRefresh: () => void
  /** Counts manual refreshes, so an open search can walk its folders again. */
  refreshCount: number
} {
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [refreshCount, setRefreshCount] = useState(0)
  const [showRefreshSpinner, setShowRefreshSpinner] = useState(false)
  const isRefreshingRef = useRef(false)
  const spinnerTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  const clearSpinnerTimer = useCallback(() => {
    if (spinnerTimerRef.current !== null) {
      window.clearTimeout(spinnerTimerRef.current)
      spinnerTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearSpinnerTimer()
    }
  }, [clearSpinnerTimer])

  const handleRefresh = useCallback(() => {
    if (isRefreshingRef.current) {
      return
    }

    if (!refreshTree && foldersLoading?.()) {
      return
    }
    setRefreshCount((count) => count + 1)
    if (!refreshTree) {
      return
    }
    isRefreshingRef.current = true
    setIsRefreshing(true)
    // Delay the spinner so fast local refreshes do not flicker while slow SSH refreshes remain visible.
    spinnerTimerRef.current = window.setTimeout(
      () => setShowRefreshSpinner(true),
      REFRESH_SPINNER_DELAY_MS
    )
    void refreshTree().finally(() => {
      clearSpinnerTimer()
      isRefreshingRef.current = false
      if (!mountedRef.current) {
        return
      }
      setShowRefreshSpinner(false)
      setIsRefreshing(false)
    })
  }, [clearSpinnerTimer, foldersLoading, refreshTree])

  return { isRefreshing, showRefreshSpinner, handleRefresh, refreshCount }
}
