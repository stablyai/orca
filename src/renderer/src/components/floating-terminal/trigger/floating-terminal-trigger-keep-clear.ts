// Page parts the floating terminal button must never cover, such as the item page's comment box. The button
// gets out of their way by showing just below or above them, so pages never reserve space for it.
import { useEffect, useSyncExternalStore, type RefObject } from 'react'
import type { FloatingTerminalTriggerKeepClearRect } from './floating-terminal-trigger-position'

const NONE: readonly FloatingTerminalTriggerKeepClearRect[] = []
type Registration = {
  /** Cached parentElement so layoutParentOf skips getComputedStyle when the parent hasn't changed. */
  rawParent: HTMLElement | null
  /** The column the element sits in, whose bottom bounds where the button may go below it. */
  column: HTMLElement | null
  /** Watches `column` instead, when the element's column changes. */
  watch: (column: HTMLElement | null) => void
}

type ColumnWatcher = {
  refs: number
  sync: () => void
  dispose: () => void
}

const elements = new Map<HTMLElement, Registration>()
const columnWatchers = new Map<HTMLElement, ColumnWatcher>()
const listeners = new Set<() => void>()
let rects = NONE
let pendingFrame: number | null = null

function sameCoord(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.5
}

function cancelScheduledMeasure(): void {
  if (pendingFrame !== null && typeof cancelAnimationFrame !== 'undefined') {
    cancelAnimationFrame(pendingFrame)
  }
  pendingFrame = null
}

function scheduleMeasure(): void {
  if (typeof requestAnimationFrame === 'undefined') {
    measure()
    return
  }
  if (pendingFrame !== null) {
    return
  }
  pendingFrame = requestAnimationFrame(() => {
    pendingFrame = null
    measure()
  })
}

function retainColumnWatcher(column: HTMLElement): () => void {
  let watcher = columnWatchers.get(column)
  if (!watcher) {
    const resized = new ResizeObserver(scheduleMeasure)
    const sync = (): void => {
      resized.disconnect()
      for (const box of [column, ...column.children]) {
        resized.observe(box)
      }
    }
    const added = new MutationObserver(() => {
      sync()
      scheduleMeasure()
    })
    sync()
    added.observe(column, { childList: true })
    watcher = {
      refs: 0,
      sync,
      dispose: () => {
        resized.disconnect()
        added.disconnect()
      }
    }
    columnWatchers.set(column, watcher)
  }
  watcher.refs += 1
  return () => {
    const current = columnWatchers.get(column)
    if (!current) {
      return
    }
    current.refs -= 1
    if (current.refs <= 0) {
      current.dispose()
      columnWatchers.delete(column)
    }
  }
}

function measure(): void {
  const next: FloatingTerminalTriggerKeepClearRect[] = []
  for (const [element, registration] of elements) {
    if (!element.isConnected || element.closest('[inert]') !== null) {
      continue
    }
    const { left, top, right, bottom } = element.getBoundingClientRect()
    // A hidden page's box measures empty and has nothing to keep clear.
    if (right > left && bottom > top) {
      const parent = element.parentElement
      if (
        parent !== registration.rawParent ||
        (registration.column && !registration.column.isConnected)
      ) {
        registration.rawParent = parent
        const column = layoutParentOf(element)
        if (column !== registration.column) {
          registration.watch(column)
        }
      }
      const paneBottom = registration.column?.getBoundingClientRect().bottom ?? window.innerHeight
      next.push({ left, top, right, bottom, paneBottom })
    }
  }
  const same =
    next.length === rects.length &&
    next.every(
      (rect, index) =>
        sameCoord(rect.left, rects[index].left) &&
        sameCoord(rect.top, rects[index].top) &&
        sameCoord(rect.right, rects[index].right) &&
        sameCoord(rect.bottom, rects[index].bottom) &&
        sameCoord(rect.paneBottom, rects[index].paneBottom)
    )
  if (same) {
    return
  }
  rects = next.length > 0 ? next : NONE
  for (const listener of listeners) {
    listener()
  }
}

/** The element that lays `element` out: past `display: contents` wrappers, which have no box to watch. */
function layoutParentOf(element: HTMLElement): HTMLElement | null {
  let parent = element.parentElement
  while (parent && getComputedStyle(parent).display === 'contents') {
    parent = parent.parentElement
  }
  return parent
}

function keepClearOf(element: HTMLElement, observeStyle: boolean): () => void {
  if (elements.size === 0) {
    window.addEventListener('resize', scheduleMeasure)
  }
  const resized = new ResizeObserver(scheduleMeasure)
  resized.observe(element)
  const moved = observeStyle ? new MutationObserver(scheduleMeasure) : null
  moved?.observe(element, { attributes: true, attributeFilter: ['style'] })
  const onTransitionEnd = (event: TransitionEvent): void => {
    if (event.propertyName === 'left' || event.propertyName === 'top') {
      scheduleMeasure()
    }
  }
  if (observeStyle) {
    element.addEventListener('transitionend', onTransitionEnd)
    element.addEventListener('transitioncancel', onTransitionEnd)
  }
  let releaseColumn = (): void => {}
  const registration: Registration = {
    rawParent: element.parentElement,
    column: null,
    watch: (column) => {
      releaseColumn()
      registration.column = column
      releaseColumn = column ? retainColumnWatcher(column) : () => {}
    }
  }
  registration.watch(layoutParentOf(element))
  elements.set(element, registration)
  measure()
  return () => {
    resized.disconnect()
    moved?.disconnect()
    if (observeStyle) {
      element.removeEventListener('transitionend', onTransitionEnd)
      element.removeEventListener('transitioncancel', onTransitionEnd)
    }
    releaseColumn()
    elements.delete(element)
    if (elements.size === 0) {
      cancelScheduledMeasure()
      window.removeEventListener('resize', scheduleMeasure)
    }
    measure()
  }
}

/** Keeps the floating terminal button off `element` while it is mounted. */
export function useKeepFloatingTerminalTriggerClear(
  element: RefObject<HTMLElement | null>,
  enabled = true,
  options?: { observeStyle?: boolean }
): void {
  const observeStyle = options?.observeStyle === true
  useEffect(() => {
    const node = enabled ? element.current : null
    return node ? keepClearOf(node, observeStyle) : undefined
  }, [element, enabled, observeStyle])
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useFloatingTerminalTriggerKeepClearRects(): readonly FloatingTerminalTriggerKeepClearRect[] {
  return useSyncExternalStore(
    subscribe,
    () => rects,
    () => NONE
  )
}
