// A focused right-panel row that leaves its list (capped out, a refresh cleared its trouble while folded,
// deleted, a wait cancelled) hands focus to its place instead of dropping it to the page: the same row (on
// the same control) if it came back under its key, else the next row, else the previous, else the section's
// own action (New automation), else its fold header. The key is the row's identity (an automation's id), so
// an unrelated row never inherits the control, even under the same title.
import { createContext, useCallback, useContext, useLayoutEffect, useRef } from 'react'
import {
  controlsOf,
  focusElement as focus,
  focusRowControl as focusRow,
  labelOf,
  PANEL_CONTROL,
  useRowFocusKeeper,
  type RowControl as Control
} from './row-focus-keeper'

const ROW = '[data-bot-panel-row]'

/** The section's action for focus after its last row leaves; false when it can't take focus. */
export const BotPanelRowLeaveAction = createContext<(() => boolean) | null>(null)

function rowsOf(section: Element): Map<string, HTMLElement> {
  const rows = new Map<string, HTMLElement>()
  for (const row of section.querySelectorAll<HTMLElement>(ROW)) {
    const key = row.dataset.botPanelRow
    if (key && !rows.has(key)) {
      rows.set(key, row)
    }
  }
  return rows
}

/**
 * The row's control that owns focus: one inside it, or the trigger of its own menu that has focus, open or
 * still animating closed (the menu is portalled out of the row, and is labelled by its trigger).
 */
function focusedControl(row: HTMLElement): HTMLElement | null {
  const active = row.ownerDocument.activeElement
  if (!active || active === row.ownerDocument.body) {
    return null
  }
  if (row.contains(active)) {
    return active.closest<HTMLElement>('button') ?? (active instanceof HTMLElement ? active : null)
  }
  const trigger = active.closest('[role="menu"]')?.getAttribute('aria-labelledby')
  return trigger ? row.querySelector<HTMLElement>(`[id="${CSS.escape(trigger)}"]`) : null
}

function focusInPlace(
  section: HTMLElement,
  key: string,
  order: readonly string[],
  control: Control,
  action: (() => boolean) | null,
  panel: Element | null
): void {
  if (!section.isConnected) {
    if (panel?.isConnected) {
      focus(panel.querySelector<HTMLElement>(PANEL_CONTROL))
    }
    return
  }
  const rows = rowsOf(section)
  if (focusRow(rows.get(key), control)) {
    return
  }
  const at = order.indexOf(key)
  const after = order.slice(at + 1)
  const before = order.slice(0, Math.max(0, at)).toReversed()
  for (const neighbour of [...after, ...before]) {
    if (focusRow(rows.get(neighbour), null)) {
      return
    }
  }
  // A full re-key leaves none of the old keys: the row now in its place is its neighbour.
  const now = [...rows.values()]
  if (now.length > 0 && focusRow(now[Math.min(Math.max(0, at), now.length - 1)], null)) {
    return
  }
  if (action?.()) {
    return
  }
  // The section header's fold toggle comes first in the section, before any row's menu button.
  if (focus(section.querySelector<HTMLElement>('button[aria-expanded]'))) {
    return
  }
  focus(panel?.querySelector<HTMLElement>(PANEL_CONTROL))
}

/**
 * The row's ref and focus handlers. Only focus inside the leaving row or its own menu moves; focus the user
 * or code had already taken elsewhere (even to the page) stays, and nothing moves focus into another
 * section or panel.
 *
 * A row that stays mounted keeps its focus too (`useRowFocusKeeper`): through a replaced or disabled
 * control, and offline.
 */
export function useBotPanelRowLeaveFocus(rowKey: string | undefined): {
  ref: (node: HTMLElement | null) => void
  onFocus: (event: React.FocusEvent) => void
  onBlur: (event: React.FocusEvent) => void
} {
  const action = useContext(BotPanelRowLeaveAction)
  const node = useRef<HTMLElement | null>(null)
  const latest = useRef({ rowKey, action })
  const keeper = useRowFocusKeeper()
  useLayoutEffect(() => {
    latest.current = { rowKey, action }
  })
  useLayoutEffect(() => {
    const rowNode = node
    const props = latest
    // Layout cleanups run before React removes the row, so its focus and its neighbours are still there.
    return () => {
      const row = rowNode.current
      const { rowKey: key, action: sectionAction } = props.current
      if (!row || !key) {
        return
      }
      const section = row.closest<HTMLElement>('section')
      const focused = section ? focusedControl(row) : null
      if (!section || !focused) {
        return
      }
      const doc = row.ownerDocument
      const order = [...rowsOf(section).keys()]
      const control = { label: labelOf(focused), index: controlsOf(row).indexOf(focused) }
      const panel = section.closest('[data-bot-home-panel]')
      // After the commit: a handoff in the same commit, or focus the user moved, wins.
      queueMicrotask(() => {
        const active = doc.activeElement
        if (!active || active === doc.body) {
          focusInPlace(section, key, order, control, sectionAction, panel)
        }
      })
    }
  }, [])
  const keeperRef = keeper.ref
  const ref = useCallback(
    (element: HTMLElement | null) => {
      node.current = element
      keeperRef(element)
    },
    [keeperRef]
  )
  return { ref, onFocus: keeper.onFocus, onBlur: keeper.onBlur }
}
