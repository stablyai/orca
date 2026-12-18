import { createContext, useCallback, useLayoutEffect, useRef } from 'react'

type MenuFocusOwner = (request: AbortController) => void

export const EmptyPanelMenuFocus = createContext<MenuFocusOwner | null>(null)

// Creating the first tab replaces its strip. The open panel owns that strip's terminal handoff.
export function useEmptyPanelMenuFocus(open: boolean): MenuFocusOwner {
  const owner = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    return () => {
      owner.current?.abort()
      owner.current = null
    }
  }, [open])
  return useCallback((request: AbortController) => {
    owner.current = request
  }, [])
}
