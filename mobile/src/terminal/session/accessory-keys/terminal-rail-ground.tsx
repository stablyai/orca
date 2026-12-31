import type { ReactNode } from 'react'
import { hexToRgb, luminance } from '#shared/color/rgba-contrast'
import { useNavRail } from '../../../layout/nav-rail'
import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import {
  sessionCommandDockShown,
  type SessionCommandDockVisibilityState
} from '../../../session/mobile-session-command-dock-shown'
import { GroundColorSchemeContext } from '../../../theme/use-mobile-color-scheme'
import { terminalFrameStyle } from '../../webview/terminal-webview-frame-styles'

type Controller = Pick<MobileSessionGroups, 'terminalState'> & SessionCommandDockVisibilityState

/** Above this, black reads better on a colour than white. */
const LIGHT_GROUND_LUMINANCE = 0.18

/**
 * The colour of the terminal whose keys stand in the iPhone Duo's side strip, for the bar and strip
 * around it; null where no terminal shows or its keys stay in the page.
 */
export function useTerminalRailGround(controller: Controller): string | null {
  const inRail = useNavRail()
  if (!inRail || !sessionCommandDockShown(controller)) {
    return null
  }
  const { activeHandle } = controller.tabState
  const active = controller.terminalState.terminals.find((one) => one.handle === activeHandle)
  return terminalFrameStyle(active?.terminalTheme).backgroundColor ?? null
}

/** Draws `children` to read on that colour, which can be dark in a light app. */
export function TerminalRailScheme(props: { controller: Controller; children: ReactNode }) {
  const ground = useTerminalRailGround(props.controller)
  const scheme =
    ground === null ? null : luminance(hexToRgb(ground)) > LIGHT_GROUND_LUMINANCE ? 'light' : 'dark'
  return <GroundColorSchemeContext value={scheme}>{props.children}</GroundColorSchemeContext>
}
