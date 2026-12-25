import { useContext } from 'react'
import { useKeyboardOcclusion } from '../../../platform/keyboard/keyboard-occlusion'
import { MobileSessionDockOverlapContext } from '../../../session/mobile-session-dock-overlap'
import { hostOs } from '../../../platform/host-os'
import { computeActiveTerminalKeyboardLift } from '../../keyboard/terminal-keyboard-avoidance-lift'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'

// Read where the layout moves, so a keyboard change re-renders those views and not the whole session.
// Expo edge-to-edge keeps window size on IME open; lift input from keyboard height without resizing the desktop PTY.
export function useMobileSessionKeyboardLift(dockBottomInset: number): number {
  const keyboardHeight = useKeyboardOcclusion()
  if (keyboardHeight <= 0) {
    return 0
  }
  // Subtract only the space actually reserved below the input dock.
  return hostOs() === 'ios' ? Math.max(0, keyboardHeight - dockBottomInset) : keyboardHeight
}

export type MobileSessionContentKeyboardLiftController = Pick<
  MobileSessionController,
  | 'activeHandle'
  | 'terminalKeyboardMetrics'
  | 'dockBottomInset'
  | 'getTerminalPaneViewport'
  | 'terminalFrameRef'
>

// The content row also lifts the active terminal by what the keyboard hides, and the toast above the dock.
// The phone dock's open keys hide the terminal's bottom the same way, so they count with the keyboard.
export function useMobileSessionContentKeyboardLift(
  controller: MobileSessionContentKeyboardLiftController
) {
  const { activeHandle, terminalKeyboardMetrics } = controller
  const keyboardLift =
    useMobileSessionKeyboardLift(controller.dockBottomInset) +
    useContext(MobileSessionDockOverlapContext)
  const activeTerminalKeyboardLift = computeActiveTerminalKeyboardLift({
    keyboardLift,
    metrics: activeHandle ? terminalKeyboardMetrics.get(activeHandle) : undefined,
    terminalFrameHeight:
      (activeHandle
        ? controller.getTerminalPaneViewport?.(activeHandle).terminalFrameRef.current?.height
        : null) ??
      controller.terminalFrameRef.current?.height ??
      0
  })
  return { keyboardLift, activeTerminalKeyboardLift }
}
