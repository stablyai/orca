import { useCallback, useEffect, useRef } from 'react'
import { subscribeOverlayCloses } from '@/lib/overlay-interaction/overlay-focus-ownership'
import type { SourceControlDisplaySection } from '#shared/source-control/listing/source-control-section-order'

type PressedAction = { worktreeId: string; button: HTMLElement; sameAction: HTMLElement[] }

const SECTION_ATTRIBUTE = 'data-source-control-section'

/** Stage and the like take their own row away; the same action on the next row gets the keyboard. */
export function useRowActionFocusReturn(
  worktreeId: string,
  list: HTMLElement | null,
  sections: readonly SourceControlDisplaySection[]
): (event: React.MouseEvent<HTMLElement>) => void {
  const pressedRef = useRef<PressedAction | null>(null)

  const returnFocus = useCallback((): void => {
    const pressed = pressedRef.current
    const focused = document.activeElement
    // A discard is confirmed in a dialog, which can outlast the row.
    if (!pressed || focused?.closest('[role="dialog"]')) {
      return
    }
    const hasMovedOn = focused !== document.body && focused !== pressed.button
    if (hasMovedOn || pressed.worktreeId !== worktreeId) {
      pressedRef.current = null
      return
    }
    if (pressed.button.isConnected) {
      return
    }
    pressedRef.current = null
    const next = pressed.sameAction.find((button) => button.isConnected)
    const firstHeader = list?.querySelector<HTMLElement>(`[${SECTION_ATTRIBUTE}] button`)
    ;(next ?? firstHeader)?.focus()
  }, [list, worktreeId])
  useEffect(() => returnFocus(), [returnFocus, sections])
  useEffect(() => subscribeOverlayCloses(() => returnFocus()), [returnFocus])

  return (event) => {
    pressedRef.current = null
    const button = event.target instanceof Element ? event.target.closest('button') : null
    // A mouse click has a count; only the keyboard needs a place to go on from.
    if (!list || !button?.ariaLabel || event.detail > 0) {
      return
    }
    const buttons = [
      ...list.querySelectorAll<HTMLElement>(`[${SECTION_ATTRIBUTE}] button[aria-label]`)
    ].filter((other) => other.ariaLabel === button.ariaLabel)
    const index = buttons.indexOf(button)
    const before = buttons.slice(0, Math.max(index, 0))
    pressedRef.current = {
      worktreeId,
      button,
      sameAction: [...buttons.slice(index + 1), ...before.toReversed()]
    }
  }
}
