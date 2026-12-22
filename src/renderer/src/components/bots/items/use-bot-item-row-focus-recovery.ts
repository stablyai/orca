// Keeps keyboard focus inside a BotItemRowsWindow when a commit moves or removes the focused row:
// restores the exact control if a live reorder dropped focus to the document, and in plain-list mode
// moves focus to the next surviving row (or preceding row) when the focused row leaves.
import { useEffect, useLayoutEffect, useRef } from 'react'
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

function pickSurvivingUid(
  items: readonly BotItem[],
  before: readonly string[],
  held: HeldRowControl
): string | null {
  const current = new Set(items.map((item) => item.uid))
  const at = before.indexOf(held.uid)
  const candidates =
    at === -1
      ? [held.uid]
      : [held.uid, ...before.slice(at + 1), ...before.slice(0, at).toReversed()]
  for (const uid of candidates) {
    if (current.has(uid)) {
      return uid
    }
  }
  return items[Math.min(held.at, items.length - 1)]?.uid ?? null
}

export function useBotItemRowFocusRecovery(
  container: React.RefObject<HTMLDivElement | null>,
  items: readonly BotItem[],
  enabled: boolean,
  disabled: boolean
): {
  onFocus: (event: React.FocusEvent<HTMLDivElement>) => void
  onBlur: (event: React.FocusEvent<HTMLDivElement>) => void
} {
  const heldRef = useRef<HeldRowControl | null>(null)
  const prevUidsRef = useRef<readonly string[]>([])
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
    prevUidsRef.current = []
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
      prevUidsRef.current = items.map((item) => item.uid)
    }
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
        prevUidsRef.current = []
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
      prevUidsRef.current = items.map((item) => item.uid)
      return
    }
    const dropped =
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
        prevUidsRef.current = items.map((item) => item.uid)
        return
      }
    }
    if (disabled) {
      forget()
      return
    }
    const targetUid = pickSurvivingUid(items, prevUidsRef.current, held)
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
    prevUidsRef.current = heldRef.current ? items.map((item) => item.uid) : []
  })

  return { onFocus, onBlur }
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
