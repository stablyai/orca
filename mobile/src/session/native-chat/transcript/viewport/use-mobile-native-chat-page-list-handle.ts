import type { useMobileNativeChatPageNavigation } from './use-mobile-native-chat-page-navigation'
import {
  useImperativeHandle,
  type Dispatch,
  type Ref,
  type RefObject,
  type SetStateAction
} from 'react'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'
import type {
  MobileNativeChatPinScroller,
  MobileNativeChatSendPin
} from './mobile-native-chat-send-pin'
import { resetDrawnToTail } from './mobile-native-chat-windowing'
import type { MobileNativeChatDrawn } from './use-mobile-native-chat-place-keeper'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'

/** The page list's handle: end-anchored offsets, and jumps to the end that the send pin can ease. */
export function useMobileNativeChatPageListHandle<
  S extends MobileNativeChatScrollNode & MobileNativeChatPinScroller
>(
  ref: Ref<MobileNativeChatListHandle>,
  args: {
    scroller: () => S | null
    write: (s: S, to: number) => void
    sendPin: MobileNativeChatSendPin<S>
    align: ReturnType<typeof useMobileNativeChatPageNavigation<S>>
    scope: () => string
    setDrawn: Dispatch<SetStateAction<MobileNativeChatDrawn>>
    touching: RefObject<boolean>
    isFollowing: () => boolean
    unhold: () => void
  }
): void {
  const { scroller, write, sendPin, align, scope, setDrawn, touching, isFollowing, unhold } = args
  const { cancelAlign, hasPreviousMessage, revealPreviousMessage, scrollRowToTop } = align
  useImperativeHandle(ref, () => {
    const toEnd = (eased: boolean) => {
      cancelAlign()
      sendPin.interrupt()
      setDrawn((was) => resetDrawnToTail(was, scope()))
      const s = scroller()
      if (s && eased) {
        sendPin.easeToEnd(s)
      } else if (s) {
        write(s, 0)
      }
      if (!touching.current && isFollowing()) {
        unhold()
      }
    }
    return {
      scrollToEnd: () => toEnd(false),
      easeToEnd: () => toEnd(true),
      expectSentRow: () => sendPin.expect(),
      forgetSentRow: () => sendPin.forget(),
      hasPreviousMessage,
      revealPreviousMessage: (keys, animated) => {
        sendPin.interrupt()
        revealPreviousMessage(keys, animated)
      },
      scrollRowToTop: (key) => {
        cancelAlign()
        sendPin.interrupt()
        scrollRowToTop(key)
      },
      scrollToOffset: ({ offset }) => {
        cancelAlign()
        const s = scroller()
        if (s) {
          write(s, offset - (s.scrollHeight - s.clientHeight))
        }
      }
    }
  }, [
    cancelAlign,
    hasPreviousMessage,
    isFollowing,
    revealPreviousMessage,
    scope,
    scroller,
    scrollRowToTop,
    sendPin,
    setDrawn,
    touching,
    unhold,
    write
  ])
}
