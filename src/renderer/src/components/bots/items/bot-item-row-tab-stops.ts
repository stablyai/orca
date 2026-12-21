// Where Tab stops inside an item row, for a long group that moves Tab on to the next row.
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { revealFocusBelowBotPanelHeader } from '../BotPanelStickyHeader'
import { isPlainSearchKey, verticalArrowDirection } from '../bot-search-keys'

/** Which end of a row focus enters at: Tab forward lands on its first control, Shift+Tab on its last. */
export type BotItemRowEdge = 'first' | 'last'

/** The row's controls Tab stops at, in order: shown and enabled; `inOrder` also in the Tab order now (a
 *  row out of the long group's Tab order has every control out of it). */
export function rowTabStops(row: HTMLElement, inOrder = true): HTMLElement[] {
  return [
    ...row.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]')
  ].filter(
    (control) =>
      (inOrder ? control.tabIndex >= 0 : control.tabIndex >= -1) &&
      // Hidden form mirrors (a checkbox's native input) are never Tab stops.
      !control.closest('[aria-hidden="true"]') &&
      !control.matches(':disabled') &&
      control.getClientRects().length > 0 &&
      getComputedStyle(control).visibility !== 'hidden'
  )
}

/** The control a row takes focus on: the row itself while its controls are off, else the end Tab came
 *  in from, else its title. */
function rowFocusControl(
  row: HTMLElement,
  edge: BotItemRowEdge | undefined,
  disabled: boolean
): HTMLElement | null {
  if (disabled) {
    return row
  }
  const title = row.querySelector<HTMLElement>('[data-bot-item-open]')
  if (!edge) {
    return title
  }
  const controls = rowTabStops(row, false)
  return (edge === 'first' ? controls[0] : controls.at(-1)) ?? title
}

export function focusBotItemRow(
  row: HTMLElement,
  edge: BotItemRowEdge | undefined,
  disabled: boolean,
  quiet: boolean
): void {
  const control = rowFocusControl(row, edge, disabled)
  if (!control) {
    return
  }
  control.focus({ preventScroll: quiet })
  revealFocusBelowBotPanelHeader(control, row)
}

/** Tab or Shift+Tab, with no other modifier and not already handled. */
export function plainTab(event: React.KeyboardEvent<HTMLElement>): boolean {
  return (
    event.key === 'Tab' &&
    !event.defaultPrevented &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey
  )
}

/** The row Tab goes on to: from a row's last control the next row, and with Shift from its first the one
 *  before (drawn, then focused at the end Tab came in from), so moving by Tab reaches every row as in a
 *  plain list. Null leaves Tab to the browser. */
export function rowTabTarget(
  event: React.KeyboardEvent<HTMLElement>,
  items: readonly BotItem[]
): { uid: string; at: number; edge: BotItemRowEdge } | null {
  const row =
    event.target instanceof HTMLElement
      ? event.target.closest<HTMLElement>('[data-bot-item-index]')
      : null
  if (!row || !event.currentTarget.contains(row)) {
    return null
  }
  const at = Number(row.dataset.botItemIndex) + (event.shiftKey ? -1 : 1)
  const controls = rowTabStops(row)
  const item = items[at]
  if ((event.shiftKey ? controls[0] : controls.at(-1)) !== event.target || !item) {
    return null
  }
  return { uid: item.uid, at, edge: event.shiftKey ? 'last' : 'first' }
}

const groupFocusers = new WeakMap<HTMLElement, (edge: 'first' | 'last') => boolean>()

export function registerBotItemGroupFocus(
  group: HTMLElement,
  focusEdge: (edge: 'first' | 'last') => boolean
): () => void {
  groupFocusers.set(group, focusEdge)
  return () => {
    if (groupFocusers.get(group) === focusEdge) {
      groupFocusers.delete(group)
    }
  }
}

/** Moves search focus to the adjacent open group in DOM order (or first if `from` is null), or back to the search input. */
export function stepAcrossSearchGroups(
  panel: HTMLElement | null,
  from: HTMLElement | null,
  direction: 1 | -1
): boolean {
  if (!panel) {
    return false
  }
  const groups = [...panel.querySelectorAll<HTMLElement>('[data-bot-item-group]')]
  const start = from ? groups.indexOf(from) + direction : direction > 0 ? 0 : groups.length - 1
  for (let i = start; i >= 0 && i < groups.length; i += direction) {
    if (groupFocusers.get(groups[i]!)?.(direction > 0 ? 'first' : 'last')) {
      return true
    }
  }
  if (direction < 0) {
    panel
      .querySelector<HTMLInputElement>('[data-bot-items-search-input]')
      ?.focus({ preventScroll: true })
    return true
  }
  return false
}

/** Focuses a row in `container` directly if drawn, else asks the window to draw and focus it. */
export function focusWindowRowAt(
  container: HTMLElement | null,
  items: readonly BotItem[],
  index: number,
  rowsTakeFocus: boolean,
  setTarget: (target: { uid: string; at: number }) => void
): boolean {
  const item = items[index]
  if (!item) {
    return false
  }
  const row = container?.querySelector<HTMLElement>(`:scope > [data-bot-item-index="${index}"]`)
  if (row) {
    focusBotItemRow(row, undefined, rowsTakeFocus, false)
    return row.contains(document.activeElement)
  }
  setTarget({ uid: item.uid, at: index })
  return true
}

/** Handles Tab, grid arrows (ArrowUp/ArrowDown/Home/End), and cross-group search arrows. */
export function handleBotItemRowsKeyDown(
  event: React.KeyboardEvent<HTMLDivElement>,
  ctx: {
    all: boolean
    disabled: boolean
    searchArrows: boolean
    items: readonly BotItem[]
    focusAt: (index: number) => boolean
    setTarget: (target: { uid: string; at: number; edge?: BotItemRowEdge }) => void
  }
): void {
  const { all, disabled, searchArrows, items, focusAt, setTarget } = ctx
  if (!all && plainTab(event)) {
    const next = disabled ? null : rowTabTarget(event, items)
    if (next) {
      event.preventDefault()
      setTarget(next)
    }
    return
  }
  if (
    (!searchArrows && all) ||
    !isPlainSearchKey(event) ||
    !(event.target instanceof Element) ||
    !event.currentTarget.contains(event.target) ||
    isEditableTarget(event.target) ||
    event.target.closest('[role="menu"], [role="menubar"], [role="listbox"]')
  ) {
    return
  }
  const row = event.target.closest<HTMLElement>('[data-bot-item-index]')
  const at = row && event.currentTarget.contains(row) ? Number(row.dataset.botItemIndex) : -1
  if (at < 0) {
    return
  }
  const direction = verticalArrowDirection(event)
  if (direction !== null) {
    const nextIndex = at + direction
    if (nextIndex >= 0 && nextIndex < items.length) {
      event.preventDefault()
      focusAt(nextIndex)
    } else if (searchArrows) {
      event.preventDefault()
      stepAcrossSearchGroups(
        event.currentTarget.closest('[data-bot-items-scroller]'),
        event.currentTarget,
        direction
      )
    }
    return
  }
  if (!all && (event.key === 'Home' || event.key === 'End')) {
    const nextIndex = event.key === 'Home' ? 0 : items.length - 1
    if (nextIndex !== at) {
      event.preventDefault()
      focusAt(nextIndex)
    }
  }
}

/** Where focus went as it left a long group's grid: still inside; elsewhere on the page, or to nothing
 *  from a row's menu (closed by the pointer) while Orca keeps focus, so Tab back in enters at the first
 *  row as in a plain list; or anywhere else (Orca in the background, a click inside the group). */
export function groupFocusLeft(event: React.FocusEvent<HTMLElement>): 'within' | 'page' | 'kept' {
  const to = event.relatedTarget
  if (to instanceof Node && event.currentTarget.contains(to)) {
    return 'within'
  }
  const fromMenu = !event.currentTarget.contains(event.target) && document.hasFocus()
  return to !== null || fromMenu ? 'page' : 'kept'
}

/** Back's row: focused (its title, or the row itself while its controls are off) and scrolled to. Back
 *  is a command, not navigation: Esc would otherwise draw Chromium's keyboard ring here. */
export function focusBotItemBackRow(row: HTMLElement | null | undefined, onRow = false): void {
  const control = onRow ? row : row?.querySelector<HTMLElement>('[data-bot-item-open]')
  control?.focus({ preventScroll: true, focusVisible: false })
  row?.scrollIntoView({ block: 'nearest' })
}
