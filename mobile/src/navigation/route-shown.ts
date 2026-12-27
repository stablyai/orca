import { createContext, useContext, useLayoutEffect, useRef } from 'react'

// False while the page's stack hides this screen under another one; screens outside that stack are always shown.
export const RouteShownContext = createContext(true)

// The stack screen a Back claim belongs to; null outside the page's stack.
export const BackClaimScopeContext = createContext<string | null>(null)

// A screen can still be visible behind the incoming one during a push.
export const RouteBackActiveContext = createContext(true)

export function useRouteShown(): boolean {
  return useContext(RouteShownContext)
}

/** Runs `onReturn` before a covered screen can be typed in again. */
export function useOnRouteReturn(onReturn: () => void): void {
  const shown = useRouteShown()
  const covered = useRef(!shown)
  const latest = useRef(onReturn)
  useLayoutEffect(() => {
    latest.current = onReturn
  })
  useLayoutEffect(() => {
    if (shown && covered.current) {
      latest.current()
    }
    covered.current = !shown
  }, [shown])
}
