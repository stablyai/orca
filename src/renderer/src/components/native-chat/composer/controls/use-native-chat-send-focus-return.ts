import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * Send that had focus as it disabled (a keyboard press hands the draft off) and comes back held by the
 * failed send gives focus to the draft, caret at the end, where the fix is. By then the browser has moved
 * focus to <body>, and Send is re-created inside its hold tooltip. Focus moved elsewhere meanwhile stays.
 */
export function useNativeChatSendFocusReturn(
  disabled: boolean,
  held: boolean,
  focusDraftEnd: (() => void) | undefined
): RefObject<HTMLButtonElement | null> {
  const ref = useRef<HTMLButtonElement>(null)
  const hadFocus = useRef(false)
  // In layout, before the browser's focus fixup takes focus off the disabled button.
  useLayoutEffect(() => {
    const button = ref.current
    hadFocus.current = disabled && button !== null && button.ownerDocument.activeElement === button
  }, [disabled])
  // After layout, so the editor already holds the returned draft.
  useEffect(() => {
    const button = ref.current
    if (!held || !hadFocus.current || !button) {
      return
    }
    hadFocus.current = false
    const active = button.ownerDocument.activeElement
    if (active === null || active === button.ownerDocument.body || active === button) {
      focusDraftEnd?.()
    }
  }, [held, focusDraftEnd])
  return ref
}
