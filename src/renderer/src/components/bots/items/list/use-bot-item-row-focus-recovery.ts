// Keeps keyboard focus inside a BotItemRowsWindow when a commit moves or removes the focused row:
// restores the exact control if a live reorder dropped focus to the document, and in plain-list mode
// moves focus to the next surviving row (or preceding row) when the focused row leaves.
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { BotItem } from '../../../../../../shared/bots/items/bot-items'
import {
  isUnderBotPanelHeader,
  revealFocusBelowBotPanelHeader
} from '../../panel/BotPanelStickyHeader'
import { focusFellToNothing } from '../../needs-you/use-needs-you-focus'
import { survivingRow } from './bot-item-row-picks'
import { focusBotItemRow } from './bot-item-row-tab-stops'
import type { BotItemsViewport } from './bot-items-viewport'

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

export function useBotItemRowFocusRecovery(
  container: React.RefObject<HTMLDivElement | null>,
  items: readonly BotItem[],
  enabled: boolean,
  disabled: boolean,
  searching: boolean,
  viewport: BotItemsViewport
): {
  onFocus: (event: React.FocusEvent<HTMLDivElement>) => void
  onBlur: (event: React.FocusEvent<HTMLDivElement>) => void
  onPointerDown: () => void
} {
  const heldRef = useRef<HeldRowControl | null>(null)
  const prevItemsRef = useRef<readonly BotItem[]>([])
  // Outside search, a row finished with the mouse doesn't pass focus to the next one.
  const byKeyboardRef = useRef(false)
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const focusedAtRender = typeof document === 'undefined' ? null : document.activeElement

  const clearLeaveTimer = (): void => {
    if (leaveTimerRef.current !== null) {
      clearTimeout(leaveTimerRef.current)
      leaveTimerRef.current = null
    }
  }

  const forget = (): void => {
    clearLeaveTimer()
    heldRef.current = null
    prevItemsRef.current = []
  }

  useEffect(() => {
    if (!enabled) {
      forget()
    }
    return clearLeaveTimer
  }, [enabled])

  const onFocus = (event: React.FocusEvent<HTMLDivElement>): void => {
    if (!enabled) {
      return
    }
    clearLeaveTimer()
    const next = readRowControl(event.target instanceof Element ? event.target : null)
    if (next) {
      heldRef.current = next
      prevItemsRef.current = items
      byKeyboardRef.current = next.control.matches(':focus-visible')
    }
  }

  // A click on the control Tab had focused keeps its :focus-visible and sends no new focus event.
  const onPointerDown = (): void => {
    byKeyboardRef.current = false
  }

  const onBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    if (!enabled) {
      return
    }
    if (event.relatedTarget instanceof Node) {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        forget()
      }
      return
    }
    // Null relatedTarget (click on blank space, window blur, or removing the focused node): decide
    // after this commit's layout effect has had a chance to recover genuine removal/reorder drops.
    clearLeaveTimer()
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null
      if (!container.current?.contains(document.activeElement)) {
        heldRef.current = null
        prevItemsRef.current = []
      }
    }, 0)
  }

  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    const held = heldRef.current
    const el = container.current
    if (!held || !el) {
      return
    }
    if (el.contains(document.activeElement)) {
      heldRef.current = readRowControl(document.activeElement) ?? held
      prevItemsRef.current = items
      return
    }
    const dropped =
      (searching || byKeyboardRef.current) &&
      focusedAtRender === held.control &&
      focusedAtRender !== document.activeElement &&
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
        prevItemsRef.current = items
        return
      }
    }
    if (disabled) {
      forget()
      return
    }
    const box = searching ? null : viewport.read()
    // Outside search, focus handed to a row out of view or under the pinned header would scroll the panel.
    const takes = (index: number): boolean => {
      if (searching) {
        return true
      }
      const node = findRowNode(el, items[index]!.uid)
      const rect = node?.getBoundingClientRect()
      return Boolean(
        box &&
        node &&
        rect &&
        rect.top < box.bottom &&
        rect.bottom > box.top &&
        !isUnderBotPanelHeader(node)
      )
    }
    const targetUid = items[survivingRow(items, prevItemsRef.current, held, takes)]?.uid
    const targetRow = targetUid ? findRowNode(el, targetUid) : null
    if (!targetRow) {
      forget()
      return
    }
    focusBotItemRow(targetRow, undefined, false, true)
    heldRef.current =
      document.activeElement && targetRow.contains(document.activeElement)
        ? readRowControl(document.activeElement)
        : null
    prevItemsRef.current = heldRef.current ? items : []
  })

  return { onFocus, onBlur, onPointerDown }
}

/** Returns focus to the search box when a focused search group empties and drops focus to the page. */
export function useEmptySearchGroupFocus(
  section: React.RefObject<HTMLElement | null>,
  list: React.RefObject<HTMLDivElement | null>,
  searching: boolean,
  present: boolean
): void {
  const prevSection = useRef<HTMLElement | null>(null)
  const focusedAtRender = typeof document === 'undefined' ? null : document.activeElement
  useLayoutEffect(() => {
    const prev = prevSection.current
    prevSection.current = section.current
    if (
      searching &&
      !present &&
      prev?.contains(focusedAtRender) &&
      !focusedAtRender?.isConnected &&
      focusFellToNothing()
    ) {
      list.current
        ?.closest('[data-bot-items-scroller]')
        ?.querySelector<HTMLInputElement>('[data-bot-items-search-input]')
        ?.focus({ preventScroll: true })
    }
  }, [searching, present, focusedAtRender, section, list])
}
