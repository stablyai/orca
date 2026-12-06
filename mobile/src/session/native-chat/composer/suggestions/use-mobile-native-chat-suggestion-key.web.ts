import { useEffect, useEffectEvent, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'

/** Tab or Right Arrow in the empty field accepts the suggestion, as on the desktop. */
export function useMobileNativeChatSuggestionKey(
  fieldRef: RefObject<TextInputInstance | null>,
  accept: () => boolean
): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      (event.key !== 'Tab' && event.key !== 'ArrowRight') ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.isComposing ||
      event.keyCode === 229
    ) {
      return
    }
    if (accept()) {
      event.preventDefault()
    }
  })
  // react-native-web's TextInput ref is the textarea itself.
  useEffect(() => {
    const field: unknown = fieldRef.current
    if (!(field instanceof HTMLElement)) {
      return
    }
    field.addEventListener('keydown', onKeyDown)
    return () => field.removeEventListener('keydown', onKeyDown)
  }, [fieldRef])
}
