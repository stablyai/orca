import { useMemo, useState, useSyncExternalStore } from 'react'
import {
  withHeldArrivals,
  withHeldProjectRecency,
  type ProjectRecencyRows
} from '#shared/sidebar-list/feed/sidebar-feed-index'
import type { WorkspaceSortBy as SortBy } from '#shared/workspace-view/workspace-row-sort'
import type { ProjectOrderBy } from '#shared/ui-chrome/ui-chrome-types'
import { mergeHeldOrder } from '#shared/collections/held-order'
import { afterRowCardCrossing } from '@/components/activity/thread-preview/hover-card-handoff'
import { reuseArrayIfEqual } from '@/lib/workspace/activity/worktree-agent-row-selectors'

/** The lists that hold their order; each holds only while engaged with itself. */
type OrderHoldList = 'projects' | 'bots'

const LIST_SELECTORS: [OrderHoldList, string][] = [
  ['projects', '[data-worktree-sidebar-container]'],
  ['bots', '[data-bot-sidebar-list]']
]

let pointerList: OrderHoldList | null = null
let pressedList: OrderHoldList | null = null
let dragList: OrderHoldList | null = null
let rowMenuList: OrderHoldList | null = null
let rowMenuObserver: MutationObserver | null = null
/** Where the pointer is while a row menu holds; null once it leaves the window. */
let menuPointer: { x: number; y: number } | null = null
let cardCrossing: ReturnType<typeof setTimeout> | null = null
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
  rowMenu: OrderHoldList | null
}

function update(next: Partial<Engagement>): void {
  const before = [pointerList, pressedList, dragList, rowMenuList].join()
  pointerList = next.pointer === undefined ? pointerList : next.pointer
  pressedList = next.pressed === undefined ? pressedList : next.pressed
  dragList = next.drag === undefined ? dragList : next.drag
  rowMenuList = next.rowMenu === undefined ? rowMenuList : next.rowMenu
  if (next.pointer !== undefined && cardCrossing !== null) {
    clearTimeout(cardCrossing)
    cardCrossing = null
  }
  if (rowMenuList === null) {
    rowMenuObserver?.disconnect()
    rowMenuObserver = null
    window.removeEventListener('pointermove', trackMenuPointer, true)
  }
  if (before !== [pointerList, pressedList, dragList, rowMenuList].join()) {
    listeners.forEach((listener) => listener())
  }
}

function isEngaged(list: OrderHoldList): boolean {
  return pointerList === list || pressedList === list || dragList === list || rowMenuList === list
}

const OPEN_ROW_MENU_TRIGGER =
  '[data-worktree-sidebar-container] [aria-haspopup="menu"][aria-expanded="true"], [data-order-hold-list="projects"][aria-expanded="true"]'

/** A project row's menu is portaled out of the list. Its button stays in the row; a right-click anchor names its list. */
function findOpenRowMenu(): HTMLElement | null {
  const menuId = document.querySelector(OPEN_ROW_MENU_TRIGGER)?.getAttribute('aria-controls')
  return menuId ? document.getElementById(menuId) : null
}

function trackMenuPointer(event: PointerEvent): void {
  menuPointer = { x: event.clientX, y: event.clientY }
}

/** A closing menu uncovers the list under a still pointer: events say so only after the rows moved, so ask the layout. */
function isMenuPointerOverProjects(): boolean {
  const rect = document.querySelector('[data-worktree-sidebar-container]')?.getBoundingClientRect()
  return (
    menuPointer !== null &&
    rect !== undefined &&
    menuPointer.x >= rect.left &&
    menuPointer.x < rect.right &&
    menuPointer.y >= rect.top &&
    menuPointer.y < rect.bottom
  )
}

/** Escape or a click elsewhere closes a menu without a pointerover, so the menu itself ends its hold. */
function observeRowMenuClose(menu: HTMLElement): void {
  rowMenuObserver?.disconnect()
  window.addEventListener('pointermove', trackMenuPointer, true)
  rowMenuObserver = new MutationObserver(() => {
    if (!menu.isConnected || menu.dataset.state !== 'open') {
      update({ rowMenu: null, ...(isMenuPointerOverProjects() && { pointer: 'projects' }) })
    }
  })
  rowMenuObserver.observe(menu, { attributeFilter: ['data-state'] })
  rowMenuObserver.observe(document.body, { childList: true })
}

const OPEN_ROW_CARD_TRIGGER =
  '[data-worktree-sidebar-container] [data-slot="hover-card-trigger"][data-state="open"]'

/** Fallback for cards without pointer tracking. */
const CARD_CROSSING_MS = 150

function isRowCardOpen(): boolean {
  return document.querySelector(OPEN_ROW_CARD_TRIGGER) !== null
}

/** Cards the pointer reached from a row; bots and other surfaces use the same card element. */
const rowCards = new WeakSet<Element>()

/** A row's details card is portaled too, so being on it is being on the row. */
function isOnRowCard(target: Element): boolean {
  const card = target.closest('[data-slot="hover-card-content"]')
  if (card && pointerList === 'projects' && isRowCardOpen()) {
    rowCards.add(card)
  }
  return card !== null && rowCards.has(card)
}

function pointerListAt(target: EventTarget | null): OrderHoldList | null {
  const onRow =
    target instanceof Element &&
    // While a menu unmounts, the pointer is briefly over the bare body.
    (target === document.body
      ? pointerList === 'projects' && isMenuPointerOverProjects()
      : isOnRowCard(target))
  return onRow ? 'projects' : orderHoldListOf(target)
}

function movePointerTo(pointer: OrderHoldList | null): void {
  const leaves = pointerList === 'projects' && pointer !== 'projects'
  const rowMenu = leaves ? findOpenRowMenu() : null
  if (rowMenu) {
    observeRowMenuClose(rowMenu)
    update({ pointer, rowMenu: 'projects' })
  } else if (leaves && pointer === null && isRowCardOpen()) {
    // Not until the card closes: one kept open for a link would freeze the order.
    if (cardCrossing === null) {
      const timer = setTimeout(() => {
        afterRowCardCrossing('[data-worktree-sidebar-container]', () => {
          // Landing on the card or returning to the list cancels this release.
          if (cardCrossing === timer) {
            update({ pointer: null })
          }
        })
      }, CARD_CROSSING_MS)
      cardCrossing = timer
    }
  } else {
    update({ pointer })
  }
}

function handlePointerOver(event: Event): void {
  if (event instanceof PointerEvent) {
    trackMenuPointer(event)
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
  update({ pointer: null, rowMenu: null })
  endAfterEvent('drag')
}

// On window: a row drag stops its pointerup there, so document never sees the press end.
const WINDOW_HANDLERS: [string, (event: Event) => void][] = [
  ['pointerover', handlePointerOver],
  [
    'pointerout',
    (event) => {
      if (event instanceof PointerEvent && event.relatedTarget === null) {
        // An open row menu still acts on its row, so it keeps the hold until it closes.
        menuPointer = null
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
      update({ pointer: null, pressed: null, drag: null, rowMenu: null })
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
  list: OrderHoldList = 'projects',
  oldestFirst = false
): string[] {
  const engaged = useListEngaged(list)
  const [shown, setShown] = useState({ ids, sortBy, oldestFirst })
  // Only Recent and Smart move on their own; a mode switch applies at once, like adds and removals.
  const holds = engaged && (sortBy === 'recent' || sortBy === 'smart')
  // Reuse an equal order: the render-time setState below would loop on a fresh array each render.
  const sameSort = shown.sortBy === sortBy && shown.oldestFirst === oldestFirst
  const nextIds =
    holds && sameSort ? mergeHeldOrder(shown.ids, ids) : reuseArrayIfEqual(shown.ids, ids)
  const changed = nextIds !== shown.ids || !sameSort
  if (changed) {
    setShown({ ids: nextIds, sortBy, oldestFirst })
  }
  return nextIds
}

/** As above for project sections in Recent order: they keep the stamps they had at engagement, or when added since. */
export function useProjectRecencyHeldWhileEngaged<T extends ProjectRecencyRows>(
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
