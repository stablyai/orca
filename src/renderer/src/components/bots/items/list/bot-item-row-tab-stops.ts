// Keyboard focus within an item row and between the panel's open groups.
import type { BotItem } from '#shared/bots/items/bot-items'
import { BOT_ITEM_GROUP_IDS, type BotItemGroupId } from '#shared/bots/bot-item-groups'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { revealFocusBelowBotPanelHeader } from '../../panel/BotPanelStickyHeader'
import { isPlainSearchKey } from './bot-item-search-keys'

/** Which end of a row focus enters at: Tab forward lands on its first control, Shift+Tab on its last. */
export type BotItemRowEdge = 'first' | 'last'

/** The row's controls Tab stops at, in order: shown and enabled; `inOrder` also in the Tab order now (a
 *  row out of the long group's Tab order has every control out of it). */
function rowTabStops(row: HTMLElement, inOrder = true): HTMLElement[] {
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
  if (quiet && control) {
    revealFocusBelowBotPanelHeader(control, row)
  }
  control?.focus({ preventScroll: quiet })
  if (!quiet && control) {
    revealFocusBelowBotPanelHeader(control, row)
  }
}

/** The snooze dialog outlives its menu, and a quick write can move the row before the dialog closes. */
export function captureBotItemRowFocus(row: HTMLElement | null): () => void {
  const panel = row?.closest<HTMLElement>('[data-bot-items-scroller]')
  const rows = [...(panel?.querySelectorAll<HTMLElement>('[data-bot-item]') ?? [])]
  const index = row ? rows.indexOf(row) : -1
  const candidates = [row, rows[index + 1], rows[index - 1]]
  return () => {
    const target = candidates.find(
      (node) => node?.isConnected && !node.closest('[inert], fieldset[disabled]')
    )
    if (target) {
      focusBotItemRow(target, undefined, false, false)
    } else {
      panel?.focus({ preventScroll: true })
    }
  }
}

/** Tab or Shift+Tab, with no other modifier and not already handled. */
function plainTab(event: React.KeyboardEvent<HTMLElement>): boolean {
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
function rowTabTarget(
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

// The unfiltered Needs you section mixes item titles with Orca's own asks. Never arrow onto an approval action.
function stepThroughNeeds(
  group: HTMLElement,
  from: HTMLElement | null,
  direction: 1 | -1
): boolean {
  const rows = [...group.querySelectorAll<HTMLElement>('[data-need-key]')]
  const start = from ? rows.indexOf(from) + direction : direction > 0 ? 0 : rows.length - 1
  for (let i = start; i >= 0 && i < rows.length; i += direction) {
    const row = rows[i]!
    const control = row.querySelector<HTMLElement>(
      '[data-bot-item-open], [role="listitem"] > button'
    )
    if (control && !control.matches(':disabled') && !control.closest('[inert]')) {
      control.focus()
      revealFocusBelowBotPanelHeader(control, row)
      return true
    }
  }
  return false
}

export function handleBotNeedsKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
  const dir = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (
    !dir ||
    !isPlainSearchKey(event) ||
    !(event.target instanceof Element) ||
    isEditableTarget(event.target)
  ) {
    return
  }
  const row = event.target.closest<HTMLElement>('[data-need-key]')
  const group = event.currentTarget
  if (row && group.contains(row)) {
    event.preventDefault()
    if (!stepThroughNeeds(group, row, dir)) {
      stepAcrossBotItemGroups(group.closest('[data-bot-items-scroller]'), 'needs_you', dir)
    }
  }
}

/** Steps between open groups in display order, or from/to the search input. */
export function stepAcrossBotItemGroups(
  panel: HTMLElement | null,
  from: BotItemGroupId | null,
  direction: 1 | -1
): boolean {
  if (!panel) {
    return false
  }
  const order = direction > 0 ? BOT_ITEM_GROUP_IDS : BOT_ITEM_GROUP_IDS.toReversed()
  for (const id of order.slice(from ? order.indexOf(from) + 1 : 0)) {
    const group = panel.querySelector<HTMLElement>(`[data-bot-item-group="${id}"]`)
    if (!group || group.closest('[inert]')) {
      continue
    }
    const focus = groupFocusers.get(group)
    if (
      focus
        ? focus(direction > 0 ? 'first' : 'last')
        : id === 'needs_you' && stepThroughNeeds(group, null, direction)
    ) {
      return true
    }
  }
  if (direction < 0) {
    const search = panel.querySelector<HTMLInputElement>('[data-bot-items-search-input]')
    if (search && !search.closest('[inert]')) {
      search.focus({ preventScroll: true })
      return true
    }
  }
  return false
}

/** A windowed group also handles Tab and Home/End. */
export function handleBotItemRowsKeyDown(
  event: React.KeyboardEvent<HTMLDivElement>,
  ctx: {
    groupId: BotItemGroupId
    all: boolean
    disabled: boolean
    items: readonly BotItem[]
    setTarget: (target: { uid: string; at: number; edge?: BotItemRowEdge }) => void
  }
): void {
  const { all, disabled, items, setTarget } = ctx
  if (!all && plainTab(event)) {
    const next = disabled ? null : rowTabTarget(event, items)
    if (next) {
      event.preventDefault()
      setTarget(next)
    }
    return
  }
  if (
    isEditableTarget(event.target) ||
    !isPlainSearchKey(event) ||
    !(event.target instanceof Element) ||
    !event.currentTarget.contains(event.target)
  ) {
    return
  }
  const row = event.target.closest<HTMLElement>('[data-bot-item-index]')
  const at = row && event.currentTarget.contains(row) ? Number(row.dataset.botItemIndex) : -1
  if (at < 0) {
    return
  }
  const dir = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (dir !== 0) {
    const nextIndex = at + dir
    const item = items[nextIndex]
    event.preventDefault()
    if (item) {
      setTarget({ uid: item.uid, at: nextIndex })
    } else {
      stepAcrossBotItemGroups(
        event.currentTarget.closest('[data-bot-items-scroller]'),
        ctx.groupId,
        dir
      )
    }
    return
  }
  if (!all && (event.key === 'Home' || event.key === 'End')) {
    const nextIndex = event.key === 'Home' ? 0 : items.length - 1
    const item = items[nextIndex]
    if (nextIndex !== at && item) {
      event.preventDefault()
      setTarget({ uid: item.uid, at: nextIndex })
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
