// Keeps keyboard focus inside a BotItemRowsWindow when a commit moves or removes the focused row:
// restores the exact control if a live reorder dropped focus to the document, and in plain-list mode
// moves focus to the next surviving row (or preceding row) when the focused row leaves.
import { useLayoutEffect, useRef } from 'react'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { revealFocusBelowBotPanelHeader } from '../BotPanelStickyHeader'
import { focusFellToNothing } from '../use-needs-you-focus'
import { focusBotItemRow } from './bot-item-row-tab-stops'

type HeldRowControl = { control: HTMLElement; uid: string; at: number }

function readRowControl(control: Element | null): HeldRowControl | null {
  if (!(control instanceof HTMLElement)) {
    return null
  }
  const row = control.closest<HTMLElement>('[data-bot-item-row]')
  const uid = row?.dataset.botItemRow
  const at = row ? Number(row.dataset.botItemIndex) : -1
  return uid !== undefined && at >= 0 ? { control, uid, at } : null
}

function findRowNode(container: HTMLElement, uid: string): HTMLElement | null {
  for (const child of container.children) {
    if (child instanceof HTMLElement && child.dataset.botItemRow === uid) {
      return child
    }
  }
  return null
}

export function useBotItemRowFocusRecovery({
  container,
  items,
  all,
  disabled
}: {
  container: React.RefObject<HTMLDivElement | null>
  items: readonly BotItem[]
  all: boolean
  disabled: boolean
}): {
  onFocus: (event: React.FocusEvent<HTMLDivElement>) => void
  onBlur: (event: React.FocusEvent<HTMLDivElement>) => void
} {
  const heldRef = useRef<HeldRowControl | null>(null)
  const focusedAtRender = typeof document === 'undefined' ? null : document.activeElement

  const onFocus = (event: React.FocusEvent<HTMLDivElement>): void => {
    const next = readRowControl(event.target instanceof Element ? event.target : null)
    if (next) {
      heldRef.current = next
    }
  }

  const onBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
      heldRef.current = null
    }
  }

  useLayoutEffect(() => {
    const held = heldRef.current
    const el = container.current
    if (!held || !el) {
      return
    }
    if (el.contains(document.activeElement)) {
      heldRef.current = readRowControl(document.activeElement) ?? held
      return
    }
    const dropped =
      focusedAtRender !== null &&
      focusedAtRender !== document.activeElement &&
      (focusedAtRender === held.control || !focusedAtRender.isConnected) &&
      focusFellToNothing()
    if (!dropped) {
      return
    }
    // Live reorder moved the focused row's DOM node and dropped focus: restore the moved control.
    const rowOfControl = held.control.closest<HTMLElement>('[data-bot-item-row]')
    const controlDisabled =
      held.control.matches(':disabled') ||
      (held.control !== rowOfControl && Boolean(held.control.closest('fieldset[disabled]')))
    if (el.contains(held.control) && !controlDisabled) {
      revealFocusBelowBotPanelHeader(held.control, rowOfControl ?? held.control)
      held.control.focus({ preventScroll: true })
      if (document.activeElement === held.control) {
        heldRef.current = readRowControl(held.control) ?? held
        return
      }
    }
    if (!all) {
      return
    }
    if (disabled) {
      heldRef.current = null
      return
    }
    const surviving = items.findIndex((item) => item.uid === held.uid)
    const targetIndex = surviving !== -1 ? surviving : Math.min(held.at, items.length - 1)
    const targetItem = items[targetIndex]
    const targetRow = targetItem ? findRowNode(el, targetItem.uid) : null
    if (!targetRow) {
      heldRef.current = null
      return
    }
    focusBotItemRow(targetRow, undefined, false, true)
    heldRef.current =
      document.activeElement && targetRow.contains(document.activeElement)
        ? readRowControl(document.activeElement)
        : null
  })

  return { onFocus, onBlur }
}
