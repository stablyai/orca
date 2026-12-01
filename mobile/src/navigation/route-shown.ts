import { createContext, useContext } from 'react'

// False while the page's stack hides this screen under another one; screens outside that stack are always shown.
export const RouteShownContext = createContext(true)

export function useRouteShown(): boolean {
  return useContext(RouteShownContext)
}
