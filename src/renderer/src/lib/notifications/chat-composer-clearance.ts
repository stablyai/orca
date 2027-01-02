import { useEffect, type RefObject } from 'react'
import { setNotificationCardLayoutVar } from './notification-card-layout-vars'
import { NOTIFICATION_CARD_STACK_BOTTOM } from './notification-card-stack-height'

/** How far a message box at the window's bottom reaches up. */
const CHAT_COMPOSER_TOP_VAR = '--chat-composer-top'
/** The bottom margin of a card in the stack that must not cover the message box. */
export const ABOVE_CHAT_COMPOSER = `max(0px, calc(var(${CHAT_COMPOSER_TOP_VAR}, 0px) + 0.5rem - ${NOTIFICATION_CARD_STACK_BOTTOM}))`

/** Higher up, a box belongs to a split above, where no card reaches. */
const BOTTOM_ZONE_PX = 120
const tops = new Map<Element, number>()

function publish(): void {
  setNotificationCardLayoutVar(
    CHAT_COMPOSER_TOP_VAR,
    tops.size > 0 ? `${Math.max(...tops.values())}px` : null
  )
}

export function useChatComposerClearance(box: RefObject<HTMLElement | null>, on: boolean): void {
  useEffect(() => {
    const element = box.current
    if (!on || !element) {
      return
    }
    // A hidden tab's box measures as nothing, so switching tabs reports here too.
    const observer = new ResizeObserver(() => {
      const { height, top, bottom } = element.getBoundingClientRect()
      if (height > 0 && window.innerHeight - bottom < BOTTOM_ZONE_PX) {
        tops.set(element, Math.round(window.innerHeight - top))
      } else {
        tops.delete(element)
      }
      publish()
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      tops.delete(element)
      publish()
    }
  }, [box, on])
}
