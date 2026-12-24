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
    cancelAlign: () => void
    hasPreviousMessage: NonNullable<MobileNativeChatListHandle['hasPreviousMessage']>
    revealPreviousMessage: NonNullable<MobileNativeChatListHandle['revealPreviousMessage']>
    scope: () => string
    setDrawn: Dispatch<SetStateAction<MobileNativeChatDrawn>>
    touching: RefObject<boolean>
    isFollowing: () => boolean
    unhold: () => void
  }
): void {
  const {
    scroller,
    write,
    sendPin,
    cancelAlign,
    hasPreviousMessage,
    revealPreviousMessage,
    scope,
    setDrawn,
    touching,
    isFollowing,
    unhold
  } = args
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
      expectSentRow: () => {
        cancelAlign()
        sendPin.expect()
      },
      forgetSentRow: () => sendPin.forget(),
      hasPreviousMessage,
      revealPreviousMessage: (keys, animated) => {
        sendPin.interrupt()
        revealPreviousMessage(keys, animated)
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
    sendPin,
    setDrawn,
    touching,
    unhold,
    write
  ])
}
