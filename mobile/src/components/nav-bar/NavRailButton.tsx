import type { ReactNode } from 'react'
import { NavRailSlot } from '../../layout/nav-rail'
import type { SideRailSlot } from '../../layout/side-rail-claims'
import { NavBarButtonGroup } from './NavBarButton'

/** One button that stands on its own in the side strip while its screen is in front. Only under `useNavRail()`. */
export function NavRailButton({ slot, children }: { slot: SideRailSlot; children: ReactNode }) {
  return (
    <NavRailSlot slot={slot}>
      <NavBarButtonGroup rail>{children}</NavBarButtonGroup>
    </NavRailSlot>
  )
}
