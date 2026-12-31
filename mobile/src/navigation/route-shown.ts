import { createContext, useContext } from 'react'

// False while the page's stack hides this screen under another one; screens outside that stack are always shown.
export const RouteShownContext = createContext(true)

// True while a panel in this screen covers most of what it still draws.
export const ScreenCoveredContext = createContext(false)

// The stack screen a Back claim belongs to; null outside the page's stack.
export const BackClaimScopeContext = createContext<string | null>(null)

// A screen can still be visible behind the incoming one during a push.
export const RouteBackActiveContext = createContext(true)

// True when the only way back from this screen is the computer's list, already on screen beside it.
export const RouteBesideHostListContext = createContext(false)

// Says whether this screen or inner page has been left and is only still sliding away.
export const RouteLeftContext = createContext<() => boolean>(() => false)

export function useRouteShown(): boolean {
  return useContext(RouteShownContext)
}
