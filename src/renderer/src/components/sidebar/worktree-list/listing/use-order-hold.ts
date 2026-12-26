import { useMemo, useState, useSyncExternalStore } from 'react'
import {
  withHeldArrivals,
  withHeldProjectRecency,
  type SidebarFeedIndex
} from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import type { WorkspaceSortBy as SortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import type { ProjectOrderBy } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { mergeHeldOrder } from './held-order'
import { reuseArrayIfEqual } from '@/lib/workspace/activity/worktree-agent-row-selectors'

/** The lists that hold their order; each holds only while engaged with itself. */
export type OrderHoldList = 'projects' | 'bots'

const LIST_SELECTORS: [OrderHoldList, string][] = [
  ['projects', '[data-worktree-sidebar-container]'],
  ['bots', '[data-bot-sidebar-list]']
]

let pointerList: OrderHoldList | null = null
let pressedList: OrderHoldList | null = null
let dragList: OrderHoldList | null = null
let rowPopupList: OrderHoldList | null = null
let rowPopupObserver: MutationObserver | null = null
/** Where the pointer is while a row popup holds; null once it leaves the window. */
let popupPointer: { x: number; y: number } | null = null
const listeners = new Set<() => void>()

export function orderHoldListOf(target: EventTarget | null): OrderHoldList | null {
  if (!(target instanceof Element)) {
    return null
  }
  return LIST_SELECTORS.find(([, selector]) => target.closest(selector) !== null)?.[0] ?? null
}

type Engagement = {
  pointer: OrderHoldList | null
  pressed: OrderHoldList | null
  drag: OrderHoldList | null
  rowPopup: OrderHoldList | null
}

function update(next: Partial<Engagement>): void {
  const before = [pointerList, pressedList, dragList, rowPopupList].join()
  pointerList = next.pointer === undefined ? pointerList : next.pointer
  pressedList = next.pressed === undefined ? pressedList : next.pressed
  dragList = next.drag === undefined ? dragList : next.drag
  rowPopupList = next.rowPopup === undefined ? rowPopupList : next.rowPopup
  if (rowPopupList === null) {
    rowPopupObserver?.disconnect()
    rowPopupObserver = null
    window.removeEventListener('pointermove', trackPopupPointer, true)
  }
  if (before !== [pointerList, pressedList, dragList, rowPopupList].join()) {
    listeners.forEach((listener) => listener())
  }
}

function isEngaged(list: OrderHoldList): boolean {
  return pointerList === list || pressedList === list || dragList === list || rowPopupList === list
}

const OPEN_ROW_MENU_TRIGGER =
  '[data-worktree-sidebar-container] [aria-haspopup="menu"][aria-expanded="true"], [data-order-hold-list="projects"][aria-expanded="true"]'

const OPEN_ROW_CARD_TRIGGER =
  '[data-worktree-sidebar-container] [data-slot="hover-card-trigger"][data-state="open"]'

/** A project row's menu is portaled out of the list. Its button stays in the row; a right-click anchor names its list. */
function findOpenRowMenu(): HTMLElement | null {
  const menuId = document.querySelector(OPEN_ROW_MENU_TRIGGER)?.getAttribute('aria-controls')
  return menuId ? document.getElementById(menuId) : null
}

/** A row's details card is portaled too, and stays open for a moment while the pointer crosses to it. */
function findOpenRowCard(): HTMLElement | null {
  return document.querySelector(OPEN_ROW_CARD_TRIGGER)
    ? document.querySelector<HTMLElement>('[data-slot="hover-card-content"][data-state="open"]')
    : null
}

function trackPopupPointer(event: PointerEvent): void {
  popupPointer = { x: event.clientX, y: event.clientY }
}

/** A closing popup uncovers the list under a still pointer: events say so only after the rows moved, so ask the layout. */
function isPopupPointerOverProjects(): boolean {
  const rect = document.querySelector('[data-worktree-sidebar-container]')?.getBoundingClientRect()
  return (
    popupPointer !== null &&
    rect !== undefined &&
    popupPointer.x >= rect.left &&
    popupPointer.x < rect.right &&
    popupPointer.y >= rect.top &&
    popupPointer.y < rect.bottom
  )
}

/** Escape or a click elsewhere closes a popup without a pointerover, so the popup itself ends its hold. */
function observeRowPopupClose(popup: HTMLElement): void {
  rowPopupObserver?.disconnect()
  window.addEventListener('pointermove', trackPopupPointer, true)
  rowPopupObserver = new MutationObserver(() => {
    if (!popup.isConnected || popup.dataset.state !== 'open') {
      update({ rowPopup: null, ...(isPopupPointerOverProjects() && { pointer: 'projects' }) })
    }
  })
  rowPopupObserver.observe(popup, { attributeFilter: ['data-state'] })
  rowPopupObserver.observe(document.body, { childList: true })
}

/** While a popup unmounts, the pointer is briefly over the bare body. */
function pointerListAt(target: EventTarget | null): OrderHoldList | null {
  return pointerList === 'projects' && target === document.body && isPopupPointerOverProjects()
    ? 'projects'
    : orderHoldListOf(target)
}

function movePointerTo(pointer: OrderHoldList | null): void {
  const rowPopup =
    pointerList === 'projects' && pointer !== 'projects'
      ? (findOpenRowMenu() ?? findOpenRowCard())
      : null
  if (rowPopup) {
    observeRowPopupClose(rowPopup)
    update({ pointer, rowPopup: 'projects' })
  } else {
    update({ pointer })
  }
}

function handlePointerOver(event: Event): void {
  if (event instanceof PointerEvent) {
    trackPopupPointer(event)
  }
  movePointerTo(pointerListAt(event.target))
}

let presses = 0

/** React renders between two listeners of one event, so the drag must finish its drop before the order moves. */
function endAfterEvent(end: 'pressed' | 'drag'): void {
  const press = presses
  setTimeout(() => {
    // A press since then holds on its own.
    if (press === presses) {
      update({ [end]: null })
    }
  })
}

// Pointer events pause during a drag, so its end also ends the hover hold.
function endNativeDrag(): void {
  update({ pointer: null, rowPopup: null })
  endAfterEvent('drag')
}

// On window: a row drag stops its pointerup there, so document never sees the press end.
const WINDOW_HANDLERS: [string, (event: Event) => void][] = [
  ['pointerover', handlePointerOver],
  [
    'pointerout',
    (event) => {
      if (event instanceof PointerEvent && event.relatedTarget === null) {
        // An open row popup still belongs to its row, so it keeps the hold until it closes.
        popupPointer = null
        movePointerTo(null)
      }
    }
  ],
  [
    'pointerdown',
    (event) => {
      presses += 1
      update({ pressed: orderHoldListOf(event.target), drag: null })
    }
  ],
  ['pointerup', () => endAfterEvent('pressed')],
  ['pointercancel', () => endAfterEvent('pressed')],
  // The release can then go to another app. A row's own blur passes here too.
  ['blur', (event) => event.target === window && endAfterEvent('pressed')],
  ['dragstart', (event) => update({ drag: orderHoldListOf(event.target) })],
  ['dragend', endNativeDrag],
  ['drop', endNativeDrag]
]

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    for (const [type, handler] of WINDOW_HANDLERS) {
      window.addEventListener(type, handler, true)
    }
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      for (const [type, handler] of WINDOW_HANDLERS) {
        window.removeEventListener(type, handler, true)
      }
      update({ pointer: null, pressed: null, drag: null, rowPopup: null })
    }
  }
}

const notEngaged = (): boolean => false
const ENGAGED_BY_LIST: Record<OrderHoldList, () => boolean> = {
  projects: () => isEngaged('projects'),
  bots: () => isEngaged('bots')
}

function useListEngaged(list: OrderHoldList): boolean {
  return useSyncExternalStore(subscribe, ENGAGED_BY_LIST[list], notEngaged)
}

/** Hold Recent/Smart order during hover or drag so clicks cannot target moving rows; release on leave/end. */
export function useOrderHeldWhileEngaged(
  ids: string[],
  sortBy: SortBy,
  list: OrderHoldList = 'projects'
): string[] {
  const engaged = useListEngaged(list)
  const [shown, setShown] = useState({ ids, sortBy })
  // Only Recent and Smart move on their own; a mode switch applies at once, like adds and removals.
  const holds = engaged && (sortBy === 'recent' || sortBy === 'smart')
  // Reuse an equal order: the render-time setState below would loop on a fresh array each render.
  const next =
    holds && shown.sortBy === sortBy
      ? { ids: mergeHeldOrder(shown.ids, ids), sortBy }
      : { ids: reuseArrayIfEqual(shown.ids, ids), sortBy }
  const changed = next.ids !== shown.ids || next.sortBy !== shown.sortBy
  if (changed) {
    setShown(next)
  }
  return next.ids
}

/** As above for project sections in Recent order: they keep the stamps they had at engagement, or when added since. */
export function useProjectRecencyHeldWhileEngaged<T extends Pick<SidebarFeedIndex, 'worktrees'>>(
  index: T,
  projectOrderBy: ProjectOrderBy
): T {
  const holds = useListEngaged('projects') && projectOrderBy === 'recent'
  const [heldFrom, setHeldFrom] = useState<T | null>(null)
  const nextHeldFrom = useMemo(
    () => (holds ? (heldFrom ? withHeldArrivals(heldFrom, index) : index) : null),
    [holds, heldFrom, index]
  )
  if (nextHeldFrom !== heldFrom) {
    setHeldFrom(nextHeldFrom)
  }
  return useMemo(
    () => (nextHeldFrom ? withHeldProjectRecency(index, nextHeldFrom) : index),
    [index, nextHeldFrom]
  )
}
