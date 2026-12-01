import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import {
  nativeChatSendFocusStep,
  type NativeChatSendFocusClaim,
  type NativeChatSendFocusEvent
} from './native-chat-send-focus-claim'

/**
 * A Send pressed from the keyboard that disables with focus on it (the browser then moves focus to <body>)
 * and whose draft comes back held by the failed send gives focus to the draft, caret at the end, where the
 * fix is. The claim's rules are `nativeChatSendFocusStep`; this feeds it Send's presses, blur and states.
 */
export function useNativeChatSendFocusReturn(state: {
  disabled: boolean
  held: boolean
  hasDraft: boolean
  focusDraftEnd: (() => void) | undefined
}): {
  ref: RefObject<HTMLButtonElement | null>
  pressed: (button: HTMLElement, keyboard: boolean) => void
  blurred: () => void
} {
  const { disabled, held, hasDraft, focusDraftEnd } = state
  const ref = useRef<HTMLButtonElement>(null)
  const claim = useRef<NativeChatSendFocusClaim>(null)
  const step = (event: NativeChatSendFocusEvent): boolean => {
    const next = nativeChatSendFocusStep(claim.current, event)
    claim.current = next.claim
    return next.returnFocus
  }
  // In layout, before the browser's focus fixup takes focus off the disabled button.
  useLayoutEffect(() => {
    const button = ref.current
    step({
      kind: 'disabled',
      disabled,
      focused: button !== null && button.ownerDocument.activeElement === button
    })
  }, [disabled])
  // After layout, so the editor already holds the returned draft.
  useEffect(() => {
    const button = ref.current
    if (!held || !button) {
      return
    }
    const active = button.ownerDocument.activeElement
    const focusLost = active === null || active === button.ownerDocument.body || active === button
    if (step({ kind: 'held', hasDraft, focusLost })) {
      focusDraftEnd?.()
    }
  }, [held, hasDraft, focusDraftEnd])
  return {
    ref,
    pressed: (button, keyboard) => {
      step({ kind: 'press', keyboard, focused: button.ownerDocument.activeElement === button })
    },
    blurred: () => {
      step({ kind: 'blur' })
    }
  }
}
