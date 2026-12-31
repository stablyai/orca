import {
  useCallback,
  useRef,
  type KeyboardEventHandler,
  type MouseEventHandler,
  type RefObject
} from 'react'
import { useReadBeforePress } from './use-read-before-press'

/** Refuses a press on a question that has just appeared. Only the card's appearance takes reading time:
 *  its own steps follow the person's own answers. */
export function useQuestionReadBeforePress(
  surfaceRef: RefObject<HTMLElement | null>,
  ownAnswer: boolean
): {
  accepts: (event: React.UIEvent | KeyboardEvent) => boolean
  noteStep: () => void
  refuseUnreadPresses: {
    onClickCapture: MouseEventHandler<HTMLElement>
    onKeyDownCapture: KeyboardEventHandler<HTMLElement>
  }
} {
  const wasRead = useReadBeforePress(surfaceRef)
  const steppedRef = useRef(false)
  const noteStep = useCallback(() => {
    steppedRef.current = true
  }, [])
  const accepts = (event: React.UIEvent | KeyboardEvent): boolean =>
    wasRead(event, ownAnswer || steppedRef.current)
  const refuseUnread = (event: React.MouseEvent | React.KeyboardEvent): void => {
    if (!accepts(event)) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  return {
    accepts,
    noteStep,
    refuseUnreadPresses: {
      onClickCapture: (event) => {
        if (event.target instanceof Element && event.target.closest('[data-answers-request]')) {
          refuseUnread(event)
        }
      },
      onKeyDownCapture: (event) => {
        const addsLine = event.shiftKey || event.altKey || event.nativeEvent.isComposing
        // Enter on any other button is a click, seen above.
        const onButton =
          event.target instanceof Element &&
          event.target.closest('button:not([data-native-chat-question-option])')
        if (event.key === 'Enter' && !addsLine && !onButton) {
          refuseUnread(event)
        }
      }
    }
  }
}
