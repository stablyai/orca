import { rgbaToHex, type Rgba } from '#shared/color/rgba-contrast'
import { parseTerminalColor } from '#shared/terminal-themes/terminal-title-contrast'
import { useNavRail } from '../../../layout/nav-rail'
import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import {
  sessionCommandDockShown,
  type SessionCommandDockVisibilityState
} from '../../../session/mobile-session-command-dock-shown'
import { terminalFrameStyle } from '../../webview/terminal-webview-frame-styles'

const BLACK: Rgba = [0, 0, 0, 1]

export type TerminalRailController = Pick<MobileSessionGroups, 'terminalState'> &
  SessionCommandDockVisibilityState

/**
 * The colour of the terminal whose keys stand in the iPhone Duo's side strip, for the bar and strip
 * around it; null where no terminal shows or its keys stay in the page.
 */
export function useTerminalRailGround(controller: TerminalRailController): string | null {
  const inRail = useNavRail()
  if (!inRail || !sessionCommandDockShown(controller)) {
    return null
  }
  const { activeHandle } = controller.tabState
  const active = controller.terminalState.terminals.find((one) => one.handle === activeHandle)
  const background = terminalFrameStyle(active?.terminalTheme).backgroundColor
  // Opaque: the bar, the strip and the terminal's edge would each stack a see-through one differently.
  return rgbaToHex(parseTerminalColor(background) ?? BLACK)
}
