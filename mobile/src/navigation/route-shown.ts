import { createContext, useContext } from 'react'

// False while the page's stack hides this screen under another one; screens outside that stack are always shown.
export const RouteShownContext = createContext(true)

// The stack screen a Back claim belongs to; null outside the page's stack.
export const BackClaimScopeContext = createContext<string | null>(null)

export function useRouteShown(): boolean {
  return useContext(RouteShownContext)
}
