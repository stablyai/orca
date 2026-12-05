import { useLayoutEffect, useState } from 'react'
import type { DictationInsertionTarget } from './dictation-insertion-target'

/** The pane the words go to; the pill floats over its bottom edge, or just above a chat composer. */
export type DictationPillAnchor = { element: HTMLElement; placement: 'over' | 'above' }

/** Fixed-position box: `left` is the pill's centre, `bottom` its distance from the window's bottom edge. */
type DictationPillBox = { left: number; bottom: number; width: number }

const PILL_MAX_WIDTH = 440
const PANE_INSET = 16
const OVER_GAP = 12
const ABOVE_GAP = 8

export function dictationPillAnchorFor(
  target: DictationInsertionTarget | null
): DictationPillAnchor | null {
  if (target?.kind === 'composer') {
    return { element: target.root, placement: 'above' }
  }
  if (target?.kind === 'terminal') {
    return { element: target.pane, placement: 'over' }
  }
  return null
}

function readPillBox(anchor: DictationPillAnchor): DictationPillBox | null {
  const { element, placement } = anchor
  if (!element.isConnected || !element.checkVisibility({ visibilityProperty: true })) {
    return null
  }
  const rect = element.getBoundingClientRect()
  if (rect.width <= PANE_INSET * 2 || rect.height === 0) {
    return null
  }
  const edge = placement === 'above' ? rect.top - ABOVE_GAP : rect.bottom - OVER_GAP
  return {
    left: rect.left + rect.width / 2,
    bottom: window.innerHeight - edge,
    width: Math.min(PILL_MAX_WIDTH, rect.width - PANE_INSET * 2)
  }
}

/** A chat composer's `data-dictation-pill-slot`, when the pill goes above one: in the dock's flow,
 *  above the composer's notices and joined card and below the queued rows, so it covers no row. Null
 *  floats the pill while the composer is hidden or gone (a non-chat tab took its place, or the chat
 *  closed during a model install), and the pill docks again once the composer shows. Switching to
 *  another chat reuses the same composer, so the pill stays docked in it. */
export function useDictationPillSlot(anchor: DictationPillAnchor | null): HTMLElement | null {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const found =
      anchor?.placement === 'above'
        ? anchor.element.querySelector<HTMLElement>('[data-dictation-pill-slot]')
        : null
    if (!anchor || !found) {
      setSlot(null)
      return
    }
    const update = (): void =>
      setSlot(
        found.isConnected && found.checkVisibility({ visibilityProperty: true }) ? found : null
      )
    update()
    // Hiding, showing or removing the composer resizes it, so this hears each one.
    const observer = new ResizeObserver(update)
    observer.observe(anchor.element)
    return () => observer.disconnect()
  }, [anchor])
  return slot
}

/** Follows the anchor pane's size; once it's hidden or gone, null puts the pill at the window's bottom centre. */
export function useDictationPillBox(anchor: DictationPillAnchor | null): DictationPillBox | null {
  const [box, setBox] = useState<DictationPillBox | null>(null)
  useLayoutEffect(() => {
    if (!anchor) {
      setBox(null)
      return
    }
    const update = (): void => setBox(readPillBox(anchor))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(anchor.element)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [anchor])
  return box
}
