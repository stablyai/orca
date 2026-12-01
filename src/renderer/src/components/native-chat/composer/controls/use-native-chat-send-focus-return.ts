import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * A Send pressed from the keyboard that disables with focus on it (the browser then moves focus to <body>)
 * and whose draft comes back held by the failed send gives focus to the draft, caret at the end, where the
 * fix is. Only that press arms it: Send usable again (typed, or Stop), or a hold with no draft back (a host
 * hold), disarms it, and focus moved elsewhere meanwhile stays where it is.
 */
export function useNativeChatSendFocusReturn(state: {
  disabled: boolean
  held: boolean
  hasDraft: boolean
  focusDraftEnd: (() => void) | undefined
}): { ref: RefObject<HTMLButtonElement | null>; pressed: (button: HTMLElement) => void } {
  const { disabled, held, hasDraft, focusDraftEnd } = state
  const ref = useRef<HTMLButtonElement>(null)
  // 'pressed': Send pressed while it had focus; 'disabled': that press then disabled it, focus still on it.
  const claim = useRef<'pressed' | 'disabled' | null>(null)
  // In layout, before the browser's focus fixup takes focus off the disabled button.
  useLayoutEffect(() => {
    const button = ref.current
    claim.current =
      disabled &&
      claim.current === 'pressed' &&
      button !== null &&
      button.ownerDocument.activeElement === button
        ? 'disabled'
        : null
  }, [disabled])
  // After layout, so the editor already holds the returned draft.
  useEffect(() => {
    if (!held || claim.current !== 'disabled') {
      return
    }
    claim.current = null
    const button = ref.current
    const active = button?.ownerDocument.activeElement
    if (
      hasDraft &&
      button &&
      (active === null || active === button.ownerDocument.body || active === button)
    ) {
      focusDraftEnd?.()
    }
  }, [held, hasDraft, focusDraftEnd])
  return {
    ref,
    pressed: (button) => {
      claim.current = button.ownerDocument.activeElement === button ? 'pressed' : null
    }
  }
}
