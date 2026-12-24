import { useEffect, type RefObject } from 'react'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'
import {
  connectMobileNativeChatScrollContact,
  type MobileNativeChatScrollEventTarget
} from './mobile-native-chat-scroll-gesture'

export type Scroller = MobileNativeChatScrollNode & MobileNativeChatScrollEventTarget
// RN 0.88 types these handles as native tags; on web they are the DOM nodes this list observes.
export function isScroller(node: unknown): node is Scroller {
  return typeof node === 'object' && node !== null && 'addEventListener' in node
}
export function domElementOf(node: unknown): Element | null {
  return typeof Element !== 'undefined' && node instanceof Element ? node : null
}

export function useMobileNativeChatScrollTouch(
  scroller: () => Scroller | null,
  touching: RefObject<boolean>,
  cancelAlign: () => void,
  hold: () => void,
  onRelease?: () => void
) {
  useEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    // A release that hands over to a fling comes right after a scroll, which still counts.
    const down = () => {
      cancelAlign()
      touching.current = true
      hold()
    }
    const up = () => {
      touching.current = false
      onRelease?.()
    }
    const contact = connectMobileNativeChatScrollContact(s, down, up, { capture: true })
    return () => {
      contact.dispose()
      touching.current = false
    }
  }, [cancelAlign, scroller, hold, onRelease, touching])
}
