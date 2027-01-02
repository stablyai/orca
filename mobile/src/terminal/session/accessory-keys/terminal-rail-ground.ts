import { rgbaToHex, type Rgba } from '#shared/color/rgba-contrast'
import { parseTerminalColor } from '#shared/terminal-themes/terminal-title-contrast'
import { useNavRail } from '../../../layout/nav-rail'
import { useOpenOverHome } from '../../../navigation/open-beside'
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
 * Where the pill goes on an iPhone Duo: on end in the strip, or, beside Home's list, whose tabs fill
 * the strip, above the field. Neither on any other device.
 */
export function useTerminalKeysPlace(): { keysInRail: boolean; keysOverField: boolean } {
  const navRail = useNavRail()
  const besideHome = useOpenOverHome() !== null
  return { keysInRail: navRail && !besideHome, keysOverField: navRail && besideHome }
}

/** The terminal's own colour. Opaque: parts that stack a see-through one would each come out different. */
export function activeTerminalGround(controller: TerminalRailController): string {
  const { activeHandle } = controller.tabState
  const active = controller.terminalState.terminals.find((one) => one.handle === activeHandle)
  const background = terminalFrameStyle(active?.terminalTheme).backgroundColor
  return rgbaToHex(parseTerminalColor(background) ?? BLACK)
}

/**
 * That colour for the bar and strip around a terminal whose keys stand in the iPhone Duo's side
 * strip; null where no terminal shows or its keys stay in the page.
 */
export function useTerminalRailGround(controller: TerminalRailController): string | null {
  const { keysInRail } = useTerminalKeysPlace()
  return keysInRail && sessionCommandDockShown(controller) ? activeTerminalGround(controller) : null
}
