import { useCallback, type RefObject } from 'react'

/** Wraps a toolbar action that can unmount the toolbar, and the focus it held, when no rows remain. */
export function useKeepFocusInActivity<TValue>(
  fallbackFocusRef: RefObject<HTMLElement | null>,
  action: (value: TValue) => void
): (value: TValue) => void {
  return useCallback(
    (value) => {
      action(value)
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) {
          fallbackFocusRef.current?.focus({ preventScroll: true })
        }
      })
    },
    [fallbackFocusRef, action]
  )
}
