import { useLayoutEffect, useState } from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  getDictationComposerElement,
  subscribeDictationComposerTargets
} from '@/store/slices/dictation/dictation-composer-registry'
import type { DictationInsertionTarget } from './dictation-insertion-target'

/** Where the words go; the pill floats over a pane's bottom edge, or just above a composer or a lone field. */
export type DictationPillAnchor = {
  element: HTMLElement
  placement: 'over' | 'above' | 'field'
  /** Re-resolves the live element when a surface unmounts (e.g. while Settings is open) and remounts. */
  resolve?: () => HTMLElement | null
  subscribe?: (onChange: () => void) => () => void
  /** The live field the words go to, wherever the pill itself is placed. */
  field?: () => HTMLElement | null
}

/** Fixed-position box: `left` is the pill's centre, `bottom` its distance from the window's bottom edge. */
type DictationPillBox = { left: number; bottom: number; width: number }

/** `overPopover`: the anchor is inside a popover, so the pill stacks over it. `slot`: a chat composer's
 *  `data-dictation-pill-slot`, in the dock's flow above its notices and joined card and below the
 *  queued rows, so the pill covers no row; null while the composer is hidden or gone. */
type DictationPillPlace = {
  box: DictationPillBox | null
  overPopover: boolean
  slot: HTMLElement | null
}

const PILL_MAX_WIDTH = 440
const PILL_HEIGHT = 40
const PANE_INSET = 16
const OVER_GAP = 12
const ABOVE_GAP = 8
const ANCHOR_PANE_SELECTOR = '[data-structured-agent-session-overlay-tab-id], .pane[data-pane-id]'
const ANCHOR_COLUMN_SELECTOR = '[data-app-page-column]'
const POPOVER_SELECTOR = '[data-slot="popover-content"]'
const START_PAGE_BOX = '[data-start-page-box]'
const UNPLACED: DictationPillPlace = { box: null, overPopover: false, slot: null }

const selectActiveView = <T>(value: T): T => value

function findTerminalPaneElement(tabId: string, paneId: number): HTMLElement | null {
  const tabs = document.querySelectorAll<HTMLElement>('[data-terminal-tab-id]')
  for (const tab of tabs) {
    if (tab.dataset.terminalTabId !== tabId) {
      continue
    }
    const pane = tab.querySelector<HTMLElement>(`.pane[data-pane-id="${paneId}"]`)
    if (pane?.isConnected) {
      return pane
    }
  }
  return null
}

export function dictationPillAnchorFor(
  target: DictationInsertionTarget | null
): DictationPillAnchor | null {
  if (target?.kind === 'composer') {
    const { scopeKey } = target
    const field = (): HTMLElement | null => {
      const root = target.scopeKey ? getDictationComposerElement(target.scopeKey) : target.root
      return root?.isConnected
        ? root.querySelector('textarea:enabled, [contenteditable="true"]')
        : null
    }
    if (scopeKey) {
      return {
        element: target.root,
        placement: 'above',
        // The old composer stays on screen until the one its draft moved to is shown.
        resolve: () =>
          getDictationComposerElement(scopeKey) ??
          getDictationComposerElement(target.scopeKey ?? scopeKey),
        subscribe: subscribeDictationComposerTargets,
        field
      }
    }
    return { element: target.root, placement: 'above', field }
  }
  if (target?.kind === 'terminal') {
    const { pane, tabId, paneId } = target
    return {
      element: pane,
      placement: 'over',
      resolve: () => (pane.isConnected ? pane : findTerminalPaneElement(tabId, paneId))
    }
  }
  if (target?.kind === 'text' && target.element instanceof HTMLInputElement) {
    const { element } = target
    // The start page's small fields sit under its box, where the pill would cover the box's controls.
    const box = element.closest('[data-start-page]')?.querySelector<HTMLElement>(START_PAGE_BOX)
    return box ? { element: box, placement: 'above' } : { element, placement: 'field' }
  }
  return null
}

function resolveAnchorElement(anchor: DictationPillAnchor): HTMLElement | null {
  const element = anchor.resolve ? anchor.resolve() : anchor.element
  return element?.isConnected ? element : null
}

export function isElementVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest('[inert]') !== null) {
    return false
  }
  return typeof element.checkVisibility === 'function'
    ? element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    : true
}

/** A field can be narrower than the pill or touch the window's edge, so the pill is kept inside the window. */
function readFieldPillBox(rect: DOMRect): DictationPillBox {
  const width = Math.min(PILL_MAX_WIDTH, window.innerWidth - PANE_INSET * 2)
  const inset = PANE_INSET + width / 2
  const left = Math.min(
    Math.max(rect.left + rect.width / 2, inset),
    Math.max(inset, window.innerWidth - inset)
  )
  const fitsAbove = rect.top - ABOVE_GAP - PILL_HEIGHT >= ABOVE_GAP
  const edge = fitsAbove ? rect.top - ABOVE_GAP : rect.bottom + ABOVE_GAP + PILL_HEIGHT
  return { left, bottom: window.innerHeight - edge, width }
}

function readPillBox(
  element: HTMLElement,
  placement: DictationPillAnchor['placement']
): DictationPillBox | null {
  if (!isElementVisible(element)) {
    return null
  }
  const rect = element.getBoundingClientRect()
  if (placement === 'field') {
    if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) {
      return null
    }
    return readFieldPillBox(rect)
  }
  if (rect.width <= PANE_INSET * 2 || rect.height === 0) {
    return null
  }
  if (placement === 'above' && rect.top < ABOVE_GAP + PILL_HEIGHT) {
    return null
  }
  const edge = placement === 'above' ? rect.top - ABOVE_GAP : rect.bottom - OVER_GAP
  return {
    left: rect.left + rect.width / 2,
    bottom: window.innerHeight - edge,
    width: Math.min(PILL_MAX_WIDTH, rect.width - PANE_INSET * 2)
  }
}

function samePillBox(a: DictationPillBox | null, b: DictationPillBox | null): boolean {
  return (
    a === b ||
    (a !== null && b !== null && a.left === b.left && a.bottom === b.bottom && a.width === b.width)
  )
}

function collectObservedTargets(element: HTMLElement | null): HTMLElement[] {
  if (!element) {
    return []
  }
  const targets = [element]
  const pane = element.closest<HTMLElement>(ANCHOR_PANE_SELECTOR)
  if (pane && !targets.includes(pane)) {
    targets.push(pane)
  }
  const column = element.closest<HTMLElement>(ANCHOR_COLUMN_SELECTOR)
  if (column && !targets.includes(column)) {
    targets.push(column)
  }
  return targets
}

function sameElements(a: readonly HTMLElement[], b: readonly HTMLElement[]): boolean {
  return a.length === b.length && a.every((element, index) => element === b[index])
}

function observeAnchor(
  anchor: DictationPillAnchor,
  onPlaceChange: (place: DictationPillPlace) => void
): () => void {
  let observed: HTMLElement[] = []
  const observer = new ResizeObserver(update)

  function syncObserved(element: HTMLElement | null): void {
    const next = collectObservedTargets(element)
    if (sameElements(observed, next)) {
      return
    }
    observer.disconnect()
    observed = next
    for (const target of observed) {
      observer.observe(target)
    }
  }

  function update(): void {
    const element = resolveAnchorElement(anchor)
    syncObserved(element)
    const slot =
      anchor.placement === 'above'
        ? element?.querySelector<HTMLElement>('[data-dictation-pill-slot]')
        : null
    onPlaceChange({
      box: element ? readPillBox(element, anchor.placement) : null,
      overPopover: Boolean(element?.closest(POPOVER_SELECTOR)),
      slot: slot && isElementVisible(slot) ? slot : null
    })
  }

  // A popover reopening around the anchor is transparent and scaled until its entrance ends.
  function onAnimationEnd({ target }: AnimationEvent): void {
    if (target instanceof Node && target.contains(observed[0] ?? null)) {
      update()
    }
  }

  const unsubscribe = anchor.subscribe?.(update)
  update()
  const startPage = anchor.element.closest('[data-start-page]')
  startPage?.setAttribute('data-dictation-open', '')
  if (startPage || anchor.placement === 'field') {
    document.addEventListener('scroll', update, true)
  }
  window.addEventListener('resize', update)
  document.addEventListener('animationend', onAnimationEnd)
  return () => {
    startPage?.removeAttribute('data-dictation-open')
    unsubscribe?.()
    observer.disconnect()
    document.removeEventListener('scroll', update, true)
    window.removeEventListener('resize', update)
    document.removeEventListener('animationend', onAnimationEnd)
  }
}

/** Follows the anchor pane's size; once it's hidden or gone, null puts the pill at the window's bottom centre. */
export function useDictationPillPlace(anchor: DictationPillAnchor | null): DictationPillPlace {
  const [place, setPlace] = useState(UNPLACED)
  const activeView = useAppStoreKeyWhen(Boolean(anchor), 'activeView', selectActiveView, null)
  useLayoutEffect(() => {
    if (!anchor) {
      setPlace(UNPLACED)
      return
    }
    return observeAnchor(anchor, (next) => {
      setPlace((prev) =>
        samePillBox(prev.box, next.box) &&
        prev.overPopover === next.overPopover &&
        prev.slot === next.slot
          ? prev
          : next
      )
    })
  }, [anchor, activeView])
  return place
}
