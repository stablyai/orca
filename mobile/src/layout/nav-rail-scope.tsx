import { createContext, useContext, type ReactNode } from 'react'

export const OutsideNavRailContext = createContext(false)
export const NavRailFrontContext = createContext(true)

/** A list or panel beside the screen keeps its own buttons in its own bar. */
export function OutsideNavRail({ when = true, children }: { when?: boolean; children: ReactNode }) {
  return <OutsideNavRailContext value={when}>{children}</OutsideNavRailContext>
}

/** One of several views kept mounted, of which only the shown one owns the strip; never more than the view around it. */
export function NavRailTab({ shown, children }: { shown: boolean; children: ReactNode }) {
  const front = useContext(NavRailFrontContext)
  return <NavRailFrontContext value={front && shown}>{children}</NavRailFrontContext>
}
