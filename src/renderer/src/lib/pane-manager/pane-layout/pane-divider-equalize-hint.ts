/** Native tooltip and accessible name for the sash hit target (#9644). */
export const PANE_DIVIDER_EQUALIZE_HINT =
  'Drag to resize. Double-click to equalize panes in this split.'

type DividerHintTarget = {
  title: string
  setAttribute?: (name: string, value: string) => void
}

/** Real DOM always has setAttribute; unit tests use partial doubles. */
export function applyDividerEqualizeHint(divider: DividerHintTarget, isVertical: boolean): void {
  divider.title = PANE_DIVIDER_EQUALIZE_HINT
  if (typeof divider.setAttribute !== 'function') {
    return
  }
  divider.setAttribute('role', 'separator')
  divider.setAttribute('aria-orientation', isVertical ? 'vertical' : 'horizontal')
  divider.setAttribute('aria-label', PANE_DIVIDER_EQUALIZE_HINT)
}
