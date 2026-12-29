import { createContext, useContext } from 'react'

// False while the page's stack hides this screen under another one; screens outside that stack are always shown.
export const RouteShownContext = createContext(true)

// True while a panel in this screen covers most of what it still draws.
export const ScreenCoveredContext = createContext(false)

// The stack screen a Back claim belongs to; null outside the page's stack.
export const BackClaimScopeContext = createContext<string | null>(null)

// A screen can still be visible behind the incoming one during a push.
export const RouteBackActiveContext = createContext(true)

export function useRouteShown(): boolean {
  return useContext(RouteShownContext)
}
