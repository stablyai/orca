// A focused right-panel row that leaves its list (capped out, a refresh cleared its trouble while folded,
// re-keyed by a re-pair, a wait cancelled) hands focus to its place instead of dropping it to the page,
// in the order a deleted row's does: the same row (on the same control) if it came back under its key or
// a new one in its place, else the next row, else the previous, else the section's own action (New automation), else its fold header.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import {
  isPointerPress,
  trackKeyboardNavigation,
  userInputCount
} from './keyboard-navigation-focus'

const ROW = '[data-bot-panel-row]'
/** The panel's settings gear: a named, visible control when the whole section is gone. */
const PANEL_CONTROL = '[data-bot-panel-gear]'

/** The section's action for focus after its last row leaves; false when it can't take focus. */
export const BotPanelRowLeaveAction = createContext<(() => boolean) | null>(null)

/** Which of the row's controls had focus: its name, then its place among them. */
type Control = { label: string | null; index: number }

function controlsOf(row: Element): HTMLElement[] {
  return [...row.querySelectorAll<HTMLElement>('button')]
}

function labelOf(control: Element): string | null {
  return control.getAttribute('aria-label') ?? control.textContent
}

function focus(element: HTMLElement | null | undefined): boolean {
  if (!element || (element instanceof HTMLButtonElement && element.disabled)) {
    return false
  }
  element.focus()
  return element.ownerDocument.activeElement === element
}

function focusRow(row: Element | undefined, control: Control | null = null): boolean {
  if (!row) {
    return false
  }
  const controls = controlsOf(row)
  return (
    (control !== null &&
      (focus(controls.find((each) => labelOf(each) === control.label)) ||
        focus(controls[control.index]))) ||
    controls.some((each) => focus(each))
  )
}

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
 * The row's control that owns focus: one inside it, or the trigger of its menu that has focus (the
 * menu is portalled out of the row, and closes with it).
 */
function focusedControl(row: HTMLElement): HTMLElement | null {
  const active = row.ownerDocument.activeElement
  if (!active || active === row.ownerDocument.body) {
    return null
  }
  if (row.contains(active)) {
    return active.closest<HTMLElement>('button') ?? (active instanceof HTMLElement ? active : null)
  }
  const menu = active.closest('[role="menu"]')
  if (!menu) {
    return null
  }
  const trigger = menu.id
    ? row.querySelector<HTMLElement>(
        `[aria-expanded="true"][aria-controls="${CSS.escape(menu.id)}"]`
      )
    : null
  if (trigger) {
    return trigger
  }
  // Its right-click menu: the row is the trigger; the name is where that menu returns focus.
  return row.dataset.state === 'open' ? (controlsOf(row)[0] ?? null) : null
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
  // Re-keyed (a re-pair): a row that was not in the list before now stands in its place; it is the
  // same row, so it gets the same control.
  const inPlace = [...rows.entries()][at]
  if (inPlace && !order.includes(inPlace[0]) && focusRow(inPlace[1], control)) {
    return
  }
  const after = order.slice(at + 1)
  const before = order.slice(0, Math.max(0, at)).toReversed()
  for (const neighbour of [...after, ...before]) {
    if (focusRow(rows.get(neighbour))) {
      return
    }
  }
  // A full re-key leaves none of the old keys: the row now in its place is its neighbour.
  const now = [...rows.values()]
  if (now.length > 0 && focusRow(now[Math.min(Math.max(0, at), now.length - 1)])) {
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
 * The row's ref and blur handler. `owned` lets another owner of focus go first (a pending delete places
 * focus when its outcome lands): this only steps in if focus is still lost a frame later and the user
 * has not pressed a key or the pointer since, as when the row left some other way first. Focus outside
 * the leaving row and its menus is never moved, and nothing moves focus into another section or panel.
 *
 * A row that stays mounted keeps its focus too: when the focused control loses it to the page with no
 * press behind it (a reorder moves the row's node, which blurs it), focus goes back to that control.
 */
export function useBotPanelRowLeaveFocus(
  rowKey: string | undefined,
  owned: boolean
): { ref: (node: HTMLElement | null) => void; onBlur: (event: React.FocusEvent) => void } {
  const action = useContext(BotPanelRowLeaveAction)
  const node = useRef<HTMLElement | null>(null)
  const latest = useRef({ rowKey, owned, action })
  useEffect(trackKeyboardNavigation, [])
  useLayoutEffect(() => {
    latest.current = { rowKey, owned, action }
  })
  useLayoutEffect(() => {
    const rowNode = node
    const props = latest
    // Layout cleanups run before React removes the row, so its focus and its neighbours are still there.
    return () => {
      const row = rowNode.current
      const { rowKey: key, owned, action: sectionAction } = props.current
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
      const place = (): void => {
        const active = doc.activeElement
        if (!active || active === doc.body) {
          focusInPlace(section, key, order, control, sectionAction, panel)
        }
      }
      if (owned) {
        const asked = userInputCount()
        requestAnimationFrame(() => {
          if (userInputCount() === asked) {
            place()
          }
        })
      } else {
        queueMicrotask(place)
      }
    }
  }, [])
  const ref = useCallback((element: HTMLElement | null) => {
    node.current = element
  }, [])
  const onBlur = useCallback((event: React.FocusEvent) => {
    const row = node.current
    const from = event.target
    if (event.relatedTarget || isPointerPress() || !row || !(from instanceof HTMLElement)) {
      return
    }
    const control = { label: labelOf(from), index: controlsOf(row).indexOf(from) }
    queueMicrotask(() => {
      const active = row.ownerDocument.activeElement
      // Still mounted, and focus fell to the page: not the window losing focus, not a move elsewhere.
      if (row.isConnected && (!active || active === row.ownerDocument.body)) {
        focusRow(row, control)
      }
    })
  }, [])
  return { ref, onBlur }
}
