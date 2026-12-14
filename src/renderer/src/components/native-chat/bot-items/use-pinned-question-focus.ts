import { useLayoutEffect, useRef, type FocusEvent } from 'react'
import { BOT_ITEM_CHOICES_ATTRIBUTE } from '@/components/bots/items/bot-item-comment-typing'

export const PINNED_STEP_ATTRIBUTE = 'data-pinned-step'

/** Gone from the page, disabled or not drawn: focus can't stay on it. */
function cannotHoldFocus(element: Element): boolean {
  return !element.isConnected || element.matches(':disabled') || !element.getClientRects().length
}

function focusLost(): boolean {
  const active = document.activeElement
  return !active || active === document.body || cannotHoldFocus(active)
}

/** Keeps the keyboard's place when the pinned dock's focused control goes (its question answered, its
 *  arrow disabled): the same arrow, else the shown question's first reply, else the message box. */
export function usePinnedQuestionFocus(
  /** Changes whenever the shown question or its place does; empty with no dock. */
  place: string,
  focusComposer: () => void
) {
  const dock = useRef<HTMLDivElement>(null)
  const held = useRef(false)
  const stepped = useRef<1 | -1 | null>(null)
  const handled = useRef(place)

  useLayoutEffect(() => {
    // Shown again unchanged (a tab, an outage) is no reason to take focus.
    if (handled.current === place) {
      return
    }
    handled.current = place
    const arrow = stepped.current
    stepped.current = null
    if (!held.current || !focusLost()) {
      return
    }
    const root = dock.current
    if (!root) {
      held.current = false
      focusComposer()
      return
    }
    const shown = (selector: string): HTMLElement | undefined =>
      [...root.querySelectorAll<HTMLElement>(selector)].find((element) => !cannotHoldFocus(element))
    const take = (): boolean => {
      if (!focusLost()) {
        return true
      }
      const target =
        (arrow ? shown(`[${PINNED_STEP_ATTRIBUTE}="${arrow}"]`) : undefined) ??
        shown(`[${BOT_ITEM_CHOICES_ATTRIBUTE}] :is(button, textarea)`)
      target?.focus()
      return Boolean(target)
    }
    if (take()) {
      return
    }
    // A question not read yet has nothing to focus until its replies arrive.
    const observer = new MutationObserver(() => {
      if (take()) {
        observer.disconnect()
      }
    })
    observer.observe(root, { subtree: true, childList: true })
    return () => observer.disconnect()
  }, [place, focusComposer])

  return {
    stepped: (step: 1 | -1): void => {
      stepped.current = step
    },
    dockProps: {
      ref: dock,
      onFocus: (): void => {
        held.current = true
      },
      onBlur: (event: FocusEvent<HTMLDivElement>): void => {
        const { target, relatedTarget, currentTarget } = event
        if (relatedTarget instanceof Node) {
          held.current = currentTarget.contains(relatedTarget)
          return
        }
        // Focus went nowhere: the owner left, unless the control itself is what went.
        queueMicrotask(() => {
          if (!cannotHoldFocus(target) && document.activeElement !== target) {
            held.current = false
          }
        })
      }
    }
  }
}
