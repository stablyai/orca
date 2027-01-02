import { useContext, type ReactNode } from 'react'
import { InsideBottomDrawerContext } from '../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { useOpensBeside } from '../navigation/open-beside'
import { useAppScreenFocused } from '../navigation/use-app-screen-focus'
import { RouteBackActiveContext, useRouteShown } from '../navigation/route-shown'
import { SideRail, useSideRailGround, useSideRailStrip } from './side-rail'
import { NavRailFrontContext, OutsideNavRailContext } from './nav-rail-scope'
import type { SideRailSlot } from './side-rail-claims'
import { sideRailInUse, sideRailRoomOverKeyboard } from './side-rail-strip'

/** Whether this screen's bar buttons stand in the side strip rather than in its bar. */
export function useNavRail(): boolean {
  const strip = useSideRailStrip()
  const outside = useContext(OutsideNavRailContext)
  return useContext(InsideBottomDrawerContext) || outside ? false : sideRailInUse(strip)
}

/** Whether the strip also has room for a page's arrows and tools. Beside Home its tabs take it, so those stay in the page's own bars. */
export function useNavRailHasRoom(): boolean {
  const opensBeside = useOpensBeside()
  return useNavRail() && !opensBeside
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
