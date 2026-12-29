import { useEffect, type RefObject } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

/** While the goal is open, Escape from it or its chat's message box closes it before it can stop a turn. */
export function useThreadGoalEscape(
  open: boolean,
  toggleRef: RefObject<HTMLElement | null>,
  onClose: () => void
): void {
  const close = useLatestHandler(onClose)
  useEffect(() => {
    if (!open) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const goal = toggleRef.current?.closest('[data-native-chat-thread-goal]')
      const target = event.target
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        isImeOwnedKeyboardEvent(event) ||
        !goal ||
        !(target instanceof Element)
      ) {
        return
      }
      const inGoal = goal.contains(target)
      const composer = target.closest('[data-native-chat-composer-scope]')
      const inComposer =
        composer !== null &&
        composer.closest('[data-native-chat-root]') === goal.closest('[data-native-chat-root]')
      // An open list in the message box takes its own Escape.
      if (!inGoal && (!inComposer || target.getAttribute('aria-expanded') === 'true')) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      if (inGoal) {
        toggleRef.current?.focus({ preventScroll: true })
      }
      close()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [open, toggleRef, close])
}
