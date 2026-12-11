import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'

function focusButton(button: HTMLButtonElement | null): (() => void) | undefined {
  if (!button) {
    return undefined
  }
  button.focus({ preventScroll: true })
  if (document.activeElement === button) {
    return undefined
  }
  const frameId = requestAnimationFrame(() => {
    if (button.isConnected) {
      button.focus({ preventScroll: true })
    }
  })
  return () => cancelAnimationFrame(frameId)
}

/**
 * Keeps keyboard focus on a collapsible branch's disclosure toggle when switching between its
 * expanded `⊖` rail button (moved into `hidden="until-found"`) and its collapsed `⊕` summary pill.
 */
export function useBranchDisclosureFocus(collapsed: boolean): {
  collapseButtonRef: RefObject<HTMLButtonElement | null>
  expandButtonRef: RefObject<HTMLButtonElement | null>
  focusOnCollapse: () => void
  focusOnExpand: () => void
} {
  const collapseButtonRef = useRef<HTMLButtonElement>(null)
  const expandButtonRef = useRef<HTMLButtonElement>(null)
  const pendingTargetRef = useRef<'collapse' | 'expand' | null>(null)

  useLayoutEffect(() => {
    const target = pendingTargetRef.current
    if (!target) {
      return undefined
    }
    if (target === 'expand' && collapsed) {
      pendingTargetRef.current = null
      return focusButton(expandButtonRef.current)
    }
    if (target === 'collapse' && !collapsed) {
      pendingTargetRef.current = null
      return focusButton(collapseButtonRef.current)
    }
    return undefined
  }, [collapsed])

  const focusOnCollapse = useCallback(() => {
    pendingTargetRef.current = 'expand'
  }, [])

  const focusOnExpand = useCallback(() => {
    pendingTargetRef.current = 'collapse'
  }, [])

  return {
    collapseButtonRef,
    expandButtonRef,
    focusOnCollapse,
    focusOnExpand
  }
}
