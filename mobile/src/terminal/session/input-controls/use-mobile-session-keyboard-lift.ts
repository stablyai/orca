import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useContext, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { useOwnKeyboardOcclusion } from '../../../platform/keyboard/own-keyboard'
import { MobileSessionColumnContext } from '../../../session/mobile-session-column'
import { MobileSessionDockOverlapContext } from '../../../session/mobile-session-dock-overlap'
import { hostOs } from '../../../platform/host-os'
import { computeActiveTerminalKeyboardLift } from '../../keyboard/terminal-keyboard-avoidance-lift'

// Read where the layout moves, so a keyboard change re-renders those views and not the whole session.
// Expo edge-to-edge keeps window size on IME open; lift input from keyboard height without resizing the desktop PTY.
// `column` holds the fields it lifts for: a keyboard typing in a sheet or a panel beside it leaves it be.
export function useMobileSessionKeyboardLift(
  dockBottomInset: number,
  column?: RefObject<HostInstance | null>,
  ridesInside = false
): number {
  const keyboardHeight = useOwnKeyboardOcclusion(column, ridesInside)
  if (keyboardHeight <= 0) {
    return 0
  }
  // Subtract only the space actually reserved below the input dock.
  return hostOs() === 'ios' ? Math.max(0, keyboardHeight - dockBottomInset) : keyboardHeight
}

export type MobileSessionContentKeyboardLiftController = Pick<
  MobileSessionGroups,
  'tabState' | 'terminalState' | 'panes' | 'presentation'
>

// The content row also lifts the active terminal by what the keyboard hides, and the toast above the dock.
// The phone dock's open keys hide the terminal's bottom the same way, so they count with the keyboard.
export function useMobileSessionContentKeyboardLift({
  tabState,
  terminalState,
  panes,
  presentation
}: Pick<MobileSessionGroups, 'tabState' | 'terminalState' | 'panes' | 'presentation'>) {
  const { activeHandle } = tabState
  const { terminalKeyboardMetrics } = terminalState
  const keyboard = useMobileSessionKeyboardLift(
    presentation.dockBottomInset,
    useContext(MobileSessionColumnContext)
  )
  const keyboardLift = keyboard + useContext(MobileSessionDockOverlapContext)
  const activeTerminalKeyboardLift = computeActiveTerminalKeyboardLift({
    keyboardLift,
    metrics: activeHandle ? terminalKeyboardMetrics.get(activeHandle) : undefined,
    terminalFrameHeight:
      (activeHandle
        ? panes.getTerminalPaneViewport?.(activeHandle).terminalFrameRef.current?.height
        : null) ??
      panes.terminalFrameRef.current?.height ??
      0
  })
  return { keyboard, keyboardLift, activeTerminalKeyboardLift }
}
