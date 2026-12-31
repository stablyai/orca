import { createContext, useContext, type ReactNode } from 'react'
import { InsideBottomDrawerContext } from '../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { useAppScreenFocused } from '../navigation/use-app-screen-focus'
import { RouteBackActiveContext, useRouteShown } from '../navigation/route-shown'
import { SideRail, useSideRailGround, useSideRailStrip } from './side-rail'
import type { SideRailSlot } from './side-rail-claims'
import { sideRailInUse, sideRailRoomOverKeyboard } from './side-rail-strip'

const OutsideNavRailContext = createContext(false)
const NavRailFrontContext = createContext(true)

/** Whether this screen's bar buttons stand in the side strip rather than in its bar. */
export function useNavRail(): boolean {
  const strip = useSideRailStrip()
  const outside = useContext(OutsideNavRailContext)
  return useContext(InsideBottomDrawerContext) || outside ? false : sideRailInUse(strip)
}

/** How many single buttons the strip holds over the keyboard; null while the keyboard is down. */
export function useNavRailRoomOverKeyboard(): number | null {
  return sideRailRoomOverKeyboard(useSideRailStrip())
}

function useInFront(): boolean {
  const front = useContext(NavRailFrontContext)
  const top = useContext(RouteBackActiveContext)
  const focused = useAppScreenFocused()
  return useRouteShown() && top && front && focused
}

/** Stands `children` in the strip while the screen is the one in front. Only under `useNavRail()`. */
export function NavRailSlot({ slot, children }: { slot: SideRailSlot; children: ReactNode }) {
  return useInFront() ? <SideRail slot={slot}>{children}</SideRail> : null
}

/** Paints the strip in this screen's ground while it is in front. */
export function NavRailGround({ color }: { color: string }): null {
  const inFront = useInFront()
  useSideRailGround(inFront ? color : null)
  return null
}

/** A list or panel beside the screen keeps its own buttons in its own bar. */
export function OutsideNavRail({ children }: { children: ReactNode }) {
  return <OutsideNavRailContext value>{children}</OutsideNavRailContext>
}

/** A tab kept mounted while another one shows. */
export function NavRailTab({ shown, children }: { shown: boolean; children: ReactNode }) {
  return <NavRailFrontContext value={shown}>{children}</NavRailFrontContext>
}
