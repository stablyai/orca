import { useSideRailStrip } from '../../../layout/side-rail'
import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import {
  activeTerminalGround,
  useTerminalKeysPlace,
  useTerminalRailGround,
  type TerminalRailController
} from './terminal-rail-ground'

type Controller = TerminalRailController & Pick<MobileSessionGroups, 'presentation' | 'liveInput'>

/** Where a terminal's keys, their open panel and its colour go on an iPhone Duo; nothing changes elsewhere. */
export function useTerminalDockPlace<T extends Controller>(session: T) {
  const strip = useSideRailStrip()
  const railGround = useTerminalRailGround(session)
  const { keysOverField } = useTerminalKeysPlace()
  const inRail = railGround !== null
  return {
    inRail,
    keysOverField,
    railGround,
    // Beside the strip the field stays in the page, and the panel keeps to the strip's side.
    panel:
      strip && (inRail || keysOverField)
        ? { side: strip.side, ground: activeTerminalGround(session) }
        : undefined,
    // A tab on its way covers the page but not the strip, so its keys wait too.
    controller:
      inRail && session.presentation.pendingTabCovers
        ? { ...session, liveInput: { ...session.liveInput, canSend: false } }
        : session
  }
}
