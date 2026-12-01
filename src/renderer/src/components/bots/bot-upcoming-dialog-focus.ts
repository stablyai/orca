// Where focus goes when an automation's Delete confirm closes without deleting: the row that asked, or
// its place, whichever can take focus now (the row may be gone, or disabled by the offline fieldset).
import { focusElement, focusPanelControl, usable } from './row-focus-keeper'

/** The row's ⋯, then its other controls, then its neighbours' (next first) as `order` had them. */
export function focusRowOrNeighbour(
  section: HTMLElement,
  key: string,
  order: readonly string[]
): boolean {
  const rowOf = (rowKey: string): HTMLElement | null =>
    section.querySelector<HTMLElement>(`[data-bot-panel-row="${CSS.escape(rowKey)}"]`)
  const row = rowOf(key)
  const at = order.indexOf(key)
  const neighbours = [...order.slice(at + 1), ...order.slice(0, Math.max(0, at)).toReversed()]
  const candidates = [
    row?.querySelector<HTMLElement>('button[data-bot-row-more]'),
    ...(row?.querySelectorAll<HTMLElement>('button') ?? []),
    ...neighbours.flatMap((neighbour) => [
      ...(rowOf(neighbour)?.querySelectorAll<HTMLElement>('button') ?? [])
    ])
  ]
  const focusVisible: FocusOptions & { focusVisible?: boolean } = { focusVisible: true }
  for (const control of candidates) {
    if (usable(control)) {
      control.focus(focusVisible)
      if (control.ownerDocument.activeElement === control) {
        return true
      }
    }
  }
  return false
}

/** The section's fold header, else the panel's gear, else the panel itself. */
export function focusSectionOrPanel(section: HTMLElement | null, panel: HTMLElement | null): void {
  if (focusElement(section?.querySelector('button[aria-expanded]'))) {
    return
  }
  if (!(section && focusPanelControl(section))) {
    focusElement(panel)
  }
}
