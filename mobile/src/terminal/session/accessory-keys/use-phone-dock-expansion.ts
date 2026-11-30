import { useCallback, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { useBackClaim } from '../../../navigation/use-back-claim'
import { sessionCommandDockShown } from '../../../session/mobile-session-command-dock-shown'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { phoneDockHeight } from './phone-dock-geometry'

type Open = { readonly handle: string | null; readonly awaitingKeyboard: boolean }

export type PhoneDockExpansion = {
  /** The open keys' height, or null while they're closed. */
  readonly height: number | null
  readonly toggle: () => void
  readonly collapse: () => void
}

/**
 * The phone bar's More opens the rest of the keys under the bar, in the dock, without covering
 * the field. They stay open while keys are sent, for the terminal they were opened on, and close
 * for anything that takes the terminal away: another tab, a selection, a custom-key dialog, a
 * window that moves the keys to a rail or a tablet row, leaving the screen, or Back. Opening reads
 * the geometry once; it never refits or resubscribes the terminal.
 */
export function usePhoneDockExpansion({
  controller,
  enabled,
  keyboardLift,
  openSheet
}: {
  controller: MobileSessionController
  /** The phone's fixed bar with no rail beside it. */
  enabled: boolean
  keyboardLift: number
  /** Where there's no room even with the keyboard down: the ⋯ sheet, as before. */
  openSheet: () => void
}): PhoneDockExpansion {
  const [open, setOpen] = useState<Open | null>(null)
  const { activeHandle } = controller
  const heightAbove = (lift: number) =>
    phoneDockHeight({
      terminalHeight: controller.terminalFrameRef.current?.height ?? 0,
      keyboardLift: lift,
      metrics: activeHandle ? controller.terminalKeyboardMetrics.get(activeHandle) : undefined
    })
  const fitted = heightAbove(keyboardLift)
  if (open) {
    const takenAway =
      !enabled ||
      open.handle !== activeHandle ||
      !sessionCommandDockShown(controller) ||
      controller.selectModeActive ||
      controller.showCustomKeyModal ||
      controller.deleteKeyTarget !== null
    if (takenAway || (!open.awaitingKeyboard && fitted === null)) {
      setOpen(null)
    } else if (open.awaitingKeyboard && keyboardLift === 0) {
      // The keyboard More put away has gone: open now if that left room, else close above.
      setOpen({ handle: open.handle, awaitingKeyboard: false })
    }
  }
  const height = open && !open.awaitingKeyboard ? fitted : null
  const collapse = useCallback(() => setOpen(null), [])
  // Leaving the screen closes them, so they never come back open behind a later visit.
  useFocusEffect(useCallback(() => collapse, [collapse]))
  useBackClaim(
    open
      ? () => {
          collapse()
          return true
        }
      : null
  )
  const toggle = () => {
    if (open) {
      collapse()
    } else if (fitted !== null) {
      setOpen({ handle: activeHandle, awaitingKeyboard: false })
    } else if (keyboardLift > 0 && heightAbove(0) !== null) {
      // Too short with the keyboard up: put it away, then open once it has gone.
      controller.dismissSoftwareKeyboard()
      setOpen({ handle: activeHandle, awaitingKeyboard: true })
    } else {
      openSheet()
    }
  }
  return { height, toggle, collapse }
}
