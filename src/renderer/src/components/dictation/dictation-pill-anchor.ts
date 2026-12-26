import { useLayoutEffect, useState } from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  getDictationComposerElement,
  subscribeDictationComposerTargets
} from '@/store/slices/dictation/dictation-composer-registry'
import type { DictationInsertionTarget } from './dictation-insertion-target'

/** Where the pill floats: over a pane's bottom edge, just above a chat composer, or over an item comment box's reply row. */
export type DictationPillAnchor = {
  element: HTMLElement
  placement: 'over' | 'above' | 'replyRow'
  /** Re-resolves the live element when a surface unmounts (e.g. while Settings is open) and remounts. */
  resolve?: () => HTMLElement | null
  subscribe?: (onChange: () => void) => () => void
  /** The live field the words go to, wherever the pill itself is placed. */
  field?: () => HTMLElement | null
}

/** Fixed-position box: `left` is the pill's centre, `bottom` its distance from the window's bottom edge. */
type DictationPillBox = { left: number; bottom: number; width: number }

/** `overPopover`: the anchor is inside a popover, so the pill stacks over it. */
type DictationPillPlace = { box: DictationPillBox | null; overPopover: boolean }

const PILL_MAX_WIDTH = 440
const PANE_INSET = 16
const OVER_GAP = 12
const ABOVE_GAP = 8
// Covers the box's "Replying to" row (BotItemReplyingTo); its text line starts just below.
const REPLY_ROW_BOTTOM = 34
const ANCHOR_PANE_SELECTOR = '[data-structured-agent-session-overlay-tab-id], .pane[data-pane-id]'
const ANCHOR_COLUMN_SELECTOR = '[data-app-page-column]'
const POPOVER_SELECTOR = '[data-slot="popover-content"]'
const UNPLACED: DictationPillPlace = { box: null, overPopover: false }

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

/** The comment box below the page that holds `row`, found without searching the page's activity. */
function findItemCommentBox(row: HTMLElement): HTMLElement | null {
  let next = row.closest('[data-bot-item-scroll]')?.parentElement?.nextElementSibling
  while (next && !next.matches('[data-native-chat-composer-scope]')) {
    next = next.nextElementSibling
  }
  return next instanceof HTMLElement ? next : null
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
    // "Other…" has its question's answers above it and Send below, so its pill goes to the comment box.
    const commentBox = findItemCommentBox(target.root)
    return commentBox
      ? { element: commentBox, placement: 'replyRow', field }
      : { element: target.root, placement: 'above', field }
  }
  if (target?.kind === 'terminal') {
    const { pane, tabId, paneId } = target
    return {
      element: pane,
      placement: 'over',
      resolve: () => (pane.isConnected ? pane : findTerminalPaneElement(tabId, paneId))
    }
  }
  return null
}

function resolveAnchorElement(anchor: DictationPillAnchor): HTMLElement | null {
  const element = anchor.resolve ? anchor.resolve() : anchor.element
  return element?.isConnected ? element : null
}

function isElementVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest('[inert]') !== null) {
    return false
  }
  return typeof element.checkVisibility === 'function'
    ? element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    : true
}

function readPillBox(
  element: HTMLElement,
  placement: DictationPillAnchor['placement']
): DictationPillBox | null {
  if (!isElementVisible(element)) {
    return null
  }
  const rect = element.getBoundingClientRect()
  if (rect.width <= PANE_INSET * 2 || rect.height === 0) {
    return null
  }
  let edge = placement === 'above' ? rect.top - ABOVE_GAP : rect.bottom - OVER_GAP
  if (placement === 'replyRow') {
    edge = rect.top + REPLY_ROW_BOTTOM
  }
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
    onPlaceChange({
      box: element ? readPillBox(element, anchor.placement) : null,
      overPopover: Boolean(element?.closest(POPOVER_SELECTOR))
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
  window.addEventListener('resize', update)
  document.addEventListener('animationend', onAnimationEnd)
  return () => {
    unsubscribe?.()
    observer.disconnect()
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
        samePillBox(prev.box, next.box) && prev.overPopover === next.overPopover ? prev : next
      )
    })
  }, [anchor, activeView])
  return place
}
