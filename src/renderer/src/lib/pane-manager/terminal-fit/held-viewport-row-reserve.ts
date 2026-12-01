/** Set on a pane while its "Sized for another window" pill takes the header row. */
export const HELD_VIEWPORT_ROW_ATTRIBUTE = 'data-has-held-viewport'

const OTHER_HEADER_ROW_SELECTOR = '[data-has-title], [data-has-recent-images]'
const DEFAULT_PANE_PADDING_Y_PX = 4

/** Height the pill's row takes from the terminal host beyond the pane's usual top inset (terminal.css). */
export function heldViewportRowReserve(terminalHost: Element): number {
  const pane = terminalHost.closest(`[${HELD_VIEWPORT_ROW_ATTRIBUTE}]`)
  const view = pane?.ownerDocument.defaultView
  if (!pane || !view) {
    return 0
  }
  const lengthOf = (element: Element, name: string): number =>
    Number.parseFloat(view.getComputedStyle(element).getPropertyValue(name))
  const heldRow = lengthOf(pane, '--orca-pane-title-height')
  const paddingY = lengthOf(pane, '--pane-padding-y')
  const usualTop = pane.matches(OTHER_HEADER_ROW_SELECTOR)
    ? lengthOf(pane.ownerDocument.documentElement, '--orca-pane-title-height')
    : Number.isFinite(paddingY)
      ? paddingY
      : DEFAULT_PANE_PADDING_Y_PX
  const reserve = heldRow - usualTop
  return Number.isFinite(reserve) && reserve > 0 ? reserve : 0
}
