import { useEffect, type RefObject } from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { DictationPillAnchor } from './dictation-pill-anchor'

function fieldInPopover(anchor: DictationPillAnchor | null) {
  const field = anchor?.field?.()
  const popover = field?.closest('[data-slot="popover-content"][data-state="open"]')
  return field && popover ? { field, popover } : null
}

function nearestTabStop(
  from: Node,
  popover: Element,
  step: 'nextNode' | 'previousNode'
): HTMLElement | null {
  const walker = document.createTreeWalker(popover, NodeFilter.SHOW_ELEMENT)
  walker.currentNode = from
  while (walker[step]()) {
    const node = walker.currentNode
    if (
      node instanceof HTMLElement &&
      node.tabIndex >= 0 &&
      !node.matches(':disabled') &&
      !node.closest('[inert]') &&
      node.checkVisibility({ visibilityProperty: true })
    ) {
      return node
    }
  }
  return null
}

/** A popover loops Tab inside itself, so a pill over one takes its turn just before the field it dictates into. */
export function useDictationPillTabStops(
  pillRef: RefObject<HTMLElement | null>,
  anchor: DictationPillAnchor | null
): void {
  useEffect(() => {
    // In its slot, the pill's buttons already have their turn.
    if (!anchor?.field || anchor.slot) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key !== 'Tab' ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        isImeOwnedKeyboardEvent(event)
      ) {
        return
      }
      const place = fieldInPopover(anchor)
      const from = event.target
      if (!place || !(from instanceof HTMLElement)) {
        return
      }
      const { field, popover } = place
      const buttons = [...(pillRef.current?.querySelectorAll('button') ?? [])]
      const first = buttons[0]
      const last = buttons.at(-1)
      let next: HTMLElement | null | undefined
      if (event.shiftKey && from === field) {
        next = last
      } else if (event.shiftKey) {
        next = from === first ? nearestTabStop(field, popover, 'previousNode') : null
      } else if (from === last) {
        next = field
      } else if (popover.contains(from) && nearestTabStop(from, popover, 'nextNode') === field) {
        next = first
      }
      if (next) {
        event.preventDefault()
        next.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [pillRef, anchor])
}

/** For a press that removes its button: focus on the pill goes back to the field instead of the page. */
export function returnDictationPillFocus(
  pill: HTMLElement | null,
  anchor: DictationPillAnchor | null
): void {
  if (pill?.contains(document.activeElement)) {
    fieldInPopover(anchor)?.field.focus()
  }
}
