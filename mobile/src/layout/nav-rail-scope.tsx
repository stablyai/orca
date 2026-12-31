import { createContext, type ReactNode } from 'react'

export const OutsideNavRailContext = createContext(false)
export const NavRailFrontContext = createContext(true)

/** A list or panel beside the screen keeps its own buttons in its own bar. */
export function OutsideNavRail({ children }: { children: ReactNode }) {
  return <OutsideNavRailContext value>{children}</OutsideNavRailContext>
}

/** One of several views kept mounted, of which only the shown one owns the strip. */
export function NavRailTab({ shown, children }: { shown: boolean; children: ReactNode }) {
  return <NavRailFrontContext value={shown}>{children}</NavRailFrontContext>
}
