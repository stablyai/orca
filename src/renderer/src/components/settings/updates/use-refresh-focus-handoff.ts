import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type React from 'react'

type FocusTarget = 'trigger' | 'rowRefresh' | null

/** Keeps keyboard focus on a live control when a refresh mounts or unmounts the active surface. */
export function useRefreshFocusHandoff({
  hasBuilds,
  refreshing,
  settledOnce,
  showRowRefresh,
  triggerRef,
  pickerContentRef,
  rowRefreshRef
}: {
  hasBuilds: boolean
  refreshing: boolean
  settledOnce: boolean
  showRowRefresh: boolean
  triggerRef: React.RefObject<HTMLButtonElement | null>
  pickerContentRef: React.RefObject<HTMLDivElement | null>
  rowRefreshRef: React.RefObject<HTMLButtonElement | null>
}): {
  armFrom: (source: 'row' | 'picker') => void
  clear: () => void
} {
  const pendingTarget = useRef<FocusTarget>(null)

  const clear = useCallback((): void => {
    pendingTarget.current = null
  }, [])

  const armFrom = useCallback(
    (source: 'row' | 'picker'): void => {
      if (source === 'row') {
        const rowOwnsFocus =
          rowRefreshRef.current !== null &&
          rowRefreshRef.current.ownerDocument.activeElement === rowRefreshRef.current
        pendingTarget.current = rowOwnsFocus ? 'trigger' : null
      } else {
        pendingTarget.current = 'rowRefresh'
      }
    },
    [rowRefreshRef]
  )

  // Clicking plain text outside the refresh surface forfeits any pending focus handoff.
  useEffect(() => {
    if (!refreshing) {
      return
    }
    const doc = triggerRef.current?.ownerDocument ?? rowRefreshRef.current?.ownerDocument
    if (!doc) {
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target instanceof Node ? event.target : null
      if (target === null) {
        return
      }
      if (pendingTarget.current === 'trigger' && !rowRefreshRef.current?.contains(target)) {
        pendingTarget.current = null
      } else if (
        pendingTarget.current === 'rowRefresh' &&
        !pickerContentRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        pendingTarget.current = null
      }
    }
    doc.addEventListener('pointerdown', onPointerDown, true)
    return () => doc.removeEventListener('pointerdown', onPointerDown, true)
  }, [pickerContentRef, refreshing, rowRefreshRef, triggerRef])

  useLayoutEffect(() => {
    if (refreshing) {
      return
    }
    const doc = triggerRef.current?.ownerDocument ?? rowRefreshRef.current?.ownerDocument
    const active = doc?.activeElement ?? null
    const focusDropped = active === null || active === doc?.body
    const focusInThisPicker =
      active instanceof Node &&
      (Boolean(pickerContentRef.current?.contains(active)) ||
        Boolean(triggerRef.current?.contains(active)))
    if (hasBuilds && pendingTarget.current === 'trigger') {
      pendingTarget.current = null
      if (focusDropped) {
        triggerRef.current?.focus()
      }
    } else if (!hasBuilds && showRowRefresh && pendingTarget.current === 'rowRefresh') {
      pendingTarget.current = null
      if (focusDropped || focusInThisPicker) {
        rowRefreshRef.current?.focus()
      }
    } else if (hasBuilds && pendingTarget.current === 'rowRefresh') {
      pendingTarget.current = null
    } else if (!hasBuilds && settledOnce && pendingTarget.current === 'trigger') {
      pendingTarget.current = null
    }
  }, [
    hasBuilds,
    pickerContentRef,
    refreshing,
    rowRefreshRef,
    settledOnce,
    showRowRefresh,
    triggerRef
  ])

  return { armFrom, clear }
}
