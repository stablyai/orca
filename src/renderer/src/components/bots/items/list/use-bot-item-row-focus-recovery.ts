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
import {
  focusBotItemGroupEdge,
  focusBotItemRow,
  focusBotLiveWorkingRow
} from './bot-item-row-tab-stops'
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

type HeldSectionControl = { control: HTMLElement; liveIndex: number | null }

function readSectionControl(
  section: HTMLElement,
  control: Element | null
): HeldSectionControl | null {
  if (!(control instanceof HTMLElement) || !section.contains(control)) {
    return null
  }
  const liveRow = control.closest<HTMLElement>('[data-bot-live-index]')
  if (liveRow && section.contains(liveRow)) {
    const liveIndex = Number(liveRow.dataset.botLiveIndex)
    return liveIndex >= 0 ? { control, liveIndex } : null
  }
  const itemRow = control.closest<HTMLElement>('[data-bot-item-row]')
  if (itemRow && section.contains(itemRow)) {
    return { control, liveIndex: null }
  }
  return null
}

/** Keeps keyboard focus from falling to the page when a search group empties, its last persisted
 *  item row unmounts while live rows remain, or a focused live row reorders or leaves (in or out of search). */
export function useSearchGroupFocusRecovery({
  section,
  list,
  liveContainer,
  focusFallback,
  searching,
  present,
  itemsCount,
  liveCount,
  liveRowTakesFocus
}: {
  section: React.RefObject<HTMLElement | null>
  list: React.RefObject<HTMLDivElement | null>
  liveContainer: React.RefObject<HTMLDivElement | null>
  focusFallback?: React.RefObject<HTMLElement | null>
  searching: boolean
  present: boolean
  itemsCount: number
  liveCount: number
  liveRowTakesFocus: boolean
}): {
  onFocus: (event: React.FocusEvent<HTMLElement>) => void
  onBlur: (event: React.FocusEvent<HTMLElement>) => void
} {
  const prevSection = useRef<HTMLElement | null>(null)
  const heldRef = useRef<HeldSectionControl | null>(null)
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
  }

  useEffect(() => {
    if (!searching && liveCount === 0) {
      forget()
    }
    return clearLeaveTimer
  }, [searching, liveCount])

  const onFocus = (event: React.FocusEvent<HTMLElement>): void => {
    if (!searching && liveCount === 0) {
      return
    }
    clearLeaveTimer()
    const next = readSectionControl(
      event.currentTarget,
      event.target instanceof Element ? event.target : null
    )
    if (next && (searching || next.liveIndex !== null)) {
      heldRef.current = next
    }
  }

  const onBlur = (event: React.FocusEvent<HTMLElement>): void => {
    if (!searching && liveCount === 0 && heldRef.current === null) {
      return
    }
    if (event.relatedTarget instanceof Node) {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        forget()
      }
      return
    }
    clearLeaveTimer()
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null
      if (!section.current?.contains(document.activeElement)) {
        heldRef.current = null
      }
    }, 0)
  }

  useLayoutEffect(() => {
    const prev = prevSection.current
    prevSection.current = section.current
    const held = heldRef.current
    if (!searching && liveCount === 0 && held?.liveIndex == null) {
      return
    }
    const focusSearchInput = (): void => {
      list.current
        ?.closest('[data-bot-items-scroller]')
        ?.querySelector<HTMLInputElement>('[data-bot-items-search-input]')
        ?.focus({ preventScroll: true })
    }
    const focusPanelFallback = (): void => {
      const target =
        focusFallback?.current ??
        list.current?.closest<HTMLElement>('[data-bot-items-scroller]') ??
        null
      target?.focus({ preventScroll: true })
    }
    const focusFallbackTarget = (): void => {
      if (searching) {
        focusSearchInput()
      } else {
        focusPanelFallback()
      }
    }
    const focusFirstItemRow = (sectionEl: HTMLElement): boolean => {
      if (
        focusBotItemGroupEdge(
          sectionEl.querySelector<HTMLElement>('[data-bot-item-group]'),
          'first'
        )
      ) {
        return true
      }
      const firstRow = sectionEl.querySelector<HTMLElement>('[data-bot-item-row]')
      if (!firstRow) {
        return false
      }
      focusBotItemRow(firstRow, undefined, false, true)
      return Boolean(document.activeElement && firstRow.contains(document.activeElement))
    }
    if (!present) {
      const liveDropped =
        held !== null &&
        held.liveIndex !== null &&
        focusedAtRender === held.control &&
        focusedAtRender !== document.activeElement &&
        !focusedAtRender?.isConnected &&
        focusFellToNothing()
      const searchDropped =
        searching &&
        prev?.contains(focusedAtRender) &&
        !focusedAtRender?.isConnected &&
        focusFellToNothing()
      if (liveDropped || searchDropped) {
        focusFallbackTarget()
      }
      forget()
      return
    }
    const el = section.current
    if (!el) {
      return
    }
    if (el.contains(document.activeElement)) {
      const next = readSectionControl(el, document.activeElement)
      if (next && (searching || next.liveIndex !== null)) {
        heldRef.current = next
      }
      return
    }
    const dropped =
      held !== null &&
      focusedAtRender === held.control &&
      focusedAtRender !== document.activeElement &&
      focusFellToNothing()
    if (!dropped) {
      return
    }
    if (held.liveIndex !== null) {
      const liveEl = liveContainer.current
      // Live reorder moved the focused row's DOM node and dropped focus: restore the same control.
      if (liveEl?.contains(held.control)) {
        const rowOfControl = held.control.closest<HTMLElement>('[data-bot-live-index]')
        const controlDisabled =
          held.control.matches(':disabled') ||
          (held.control !== rowOfControl && Boolean(held.control.closest('fieldset[disabled]')))
        if (!controlDisabled) {
          revealFocusBelowBotPanelHeader(held.control, rowOfControl ?? held.control)
          held.control.focus({ preventScroll: true })
          if (document.activeElement === held.control) {
            heldRef.current = readSectionControl(el, held.control) ?? held
            return
          }
        }
        if (liveRowTakesFocus && rowOfControl && liveEl.contains(rowOfControl)) {
          revealFocusBelowBotPanelHeader(rowOfControl, rowOfControl)
          rowOfControl.focus({ preventScroll: true })
          if (document.activeElement === rowOfControl) {
            heldRef.current = readSectionControl(el, rowOfControl) ?? held
            return
          }
        }
        forget()
        return
      }
      if (focusedAtRender?.isConnected) {
        return
      }
      if (
        liveCount > 0 &&
        liveEl &&
        focusBotLiveWorkingRow(
          liveEl,
          Math.min(held.liveIndex, liveCount - 1),
          liveRowTakesFocus,
          true
        )
      ) {
        heldRef.current = readSectionControl(el, document.activeElement)
        return
      }
      if (itemsCount > 0 && focusFirstItemRow(el)) {
        forget()
        return
      }
      focusFallbackTarget()
      forget()
      return
    }
    // Only handle item-window unmounts during search; while items remain, BotItemRowsWindow owns focus recovery.
    if (!searching || itemsCount > 0 || focusedAtRender?.isConnected) {
      return
    }
    if (
      liveCount > 0 &&
      liveContainer.current &&
      focusBotLiveWorkingRow(liveContainer.current, liveCount - 1, liveRowTakesFocus, true)
    ) {
      heldRef.current = readSectionControl(el, document.activeElement)
      return
    }
    focusSearchInput()
    forget()
  })

  return { onFocus, onBlur }
}
