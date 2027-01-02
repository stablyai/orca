import { useCallback, useEffect, useRef } from 'react'
import { subscribeOverlayCloses } from '@/lib/overlay-interaction/overlay-focus-ownership'
import type { SourceControlDisplaySection } from '#shared/source-control/listing/source-control-section-order'

type PressedAction = {
  worktreeId: string
  button: HTMLElement
  section: HTMLElement
  action: string | undefined
  rowKeys: string[]
}

const SECTION_ATTRIBUTE = 'data-source-control-section'

/** A list that changes length can mount its rows again, so buttons are found by row. */
function rowActionButtons(list: HTMLElement, action: string): Map<string, HTMLElement> {
  const buttons = new Map<string, HTMLElement>()
  for (const button of list.querySelectorAll<HTMLElement>(`[data-row-action="${action}"]`)) {
    const row = button.closest<HTMLElement>('[data-source-control-path]')?.dataset
    if (row) {
      buttons.set(`${row.sourceControlArea}::${row.sourceControlPath}`, button)
    }
  }
  return buttons
}

/** Stage and Unstage go on to the next row; anything else, such as a delete, to its section heading. */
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
    if (pressed.button.isConnected || !list) {
      return
    }
    pressedRef.current = null
    const buttons = pressed.action ? rowActionButtons(list, pressed.action) : null
    const nextKey = pressed.rowKeys.find((key) => buttons?.has(key))
    const next = nextKey === undefined ? null : buttons?.get(nextKey)
    const heading =
      (pressed.section.isConnected ? pressed.section.querySelector('button') : null) ??
      list.querySelector<HTMLElement>(`[${SECTION_ATTRIBUTE}] button`)
    ;(next ?? heading)?.focus()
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
    const action = button.dataset.rowAction
    const rows = action ? [...rowActionButtons(list, action)] : []
    const index = rows.findIndex(([, other]) => other === button)
    const ordered = [...rows.slice(index), ...rows.slice(0, Math.max(index, 0)).toReversed()]
    pressedRef.current = {
      worktreeId,
      button,
      section: event.currentTarget,
      action,
      rowKeys: ordered.map(([key]) => key)
    }
  }
}
